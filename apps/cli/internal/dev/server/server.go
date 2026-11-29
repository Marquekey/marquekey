package server

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"marquekey.com/go/format"
)

const (
	Host             = "127.0.0.1"
	DefaultPort      = 4242
	heartbeatSeconds = 3600
	nonceWindow      = 600
	nonceBytes       = 16
	maxBodyBytes     = 1 << 20
	shutdownTimeout  = 5 * time.Second
	instancePrefix   = "/v1/instance/"
)

var ErrPortInUse = errors.New("the port is already in use")

type Config struct {
	Product              string
	License              string
	LicenseKey           string
	Settings             string
	Lifetime             int64
	Sign                 func(instance string, source string, now int64) (string, error)
	Revoked              bool
	InstanceLimitReached bool
	ServerDown           bool
	ClockSkew            int64
	Store                profiles.Store
	Path                 string
	Now                  func() time.Time
	OnRequest            func(method string, path string, status int)
}

type Server struct {
	URL      string
	config   Config
	listener net.Listener
	settings string
	keyHash  string
	mu       sync.Mutex
	state    saved
	seen     map[string]int64
}

func Listen(config Config, port int) (*Server, error) {
	state, err := load(config.Store, config.Path)
	if err != nil {
		return nil, err
	}
	keyHash, err := format.LicenseKeyHash(config.LicenseKey)
	if err != nil {
		return nil, output.Internal(err)
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(Host, strconv.Itoa(port)))
	if errors.Is(err, syscall.EADDRINUSE) {
		return nil, ErrPortInUse
	}
	if err != nil {
		return nil, output.Internal(err)
	}
	url := "http://" + listener.Addr().String()
	return &Server{
		URL:      url,
		config:   config,
		listener: listener,
		settings: config.Settings + "\n" + url,
		keyHash:  keyHash,
		state:    state,
		seen:     map[string]int64{},
	}, nil
}

func (s *Server) Serve(ctx context.Context) error {
	httpServer := &http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second}
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		_ = httpServer.Shutdown(shutdown)
	}()
	err := httpServer.Serve(s.listener)
	if errors.Is(err, http.ErrServerClosed) {
		<-stopped
		return nil
	}
	return output.Internal(err)
}

func timestamp(seconds int64) string {
	return time.Unix(seconds, 0).UTC().Format(time.RFC3339)
}

func (s *Server) now() int64 {
	return s.config.Now().Unix() + s.config.ClockSkew
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	s.mu.Lock()
	now := s.now()
	answer := problem("invalid_request", now)
	if err == nil {
		answer = s.answer(r, body, now)
	}
	s.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	if answer.body == nil {
		w.WriteHeader(answer.status)
	} else {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(answer.status)
		_ = json.NewEncoder(w).Encode(answer.body)
	}
	if s.config.OnRequest != nil {
		s.config.OnRequest(r.Method, r.URL.Path, answer.status)
	}
}

func (s *Server) answer(r *http.Request, body []byte, now int64) reply {
	route, isInstance := strings.CutPrefix(r.URL.Path, instancePrefix)
	if !isInstance {
		return problem("not_found", now)
	}
	if s.config.ServerDown {
		return problem("service_unavailable", now)
	}
	s.forgetExpired(now)
	switch {
	case route == "activate" && r.Method == http.MethodPost:
		return s.activate(body, now)
	case route == "challenge" && r.Method == http.MethodGet:
		return s.challenge(now)
	case route == "revocations" && r.Method == http.MethodGet:
		return reply{status: http.StatusNoContent}
	case (route == "refresh" || route == "heartbeat" || route == "deactivate") && r.Method == http.MethodPost:
		return s.signed(route, r, body, now)
	}
	return problem("not_found", now)
}

func (s *Server) forgetExpired(now int64) {
	for key, until := range s.seen {
		if until <= now {
			delete(s.seen, key)
		}
	}
}

func (s *Server) seenRequests() []string {
	hashes := []string{}
	for key := range s.seen {
		if hash, ok := strings.CutPrefix(key, "request:"); ok {
			hashes = append(hashes, hash)
		}
	}
	return hashes
}

func (s *Server) save() error {
	return s.config.Store.WriteJSON(s.config.Path, s.state)
}

func (s *Server) issue(entry *activation, now int64) error {
	bundle, err := s.config.Sign(entry.JKT, s.URL, now)
	if err != nil {
		return err
	}
	entry.Bundle = bundle
	entry.Settings = s.settings
	entry.RenewAt = now + s.config.Lifetime/2
	return nil
}

func (s *Server) renewAfter(entry *activation, now int64) string {
	next := now + heartbeatSeconds
	if entry != nil {
		next = max(now, min(next, entry.RenewAt))
	}
	return timestamp(next)
}

func (s *Server) activate(body []byte, now int64) reply {
	var input struct {
		Request string `json:"request"`
	}
	if json.Unmarshal(body, &input) != nil || input.Request == "" {
		return problem("invalid_request", now)
	}
	verified, err := format.VerifyActivationRequest(input.Request, format.ActivationRequestOptions{
		Product: s.config.Product, Channel: format.ChannelNetwork, Now: now, SeenHashes: s.seenRequests(),
	})
	if err != nil {
		return rejected(err, now)
	}
	s.seen["request:"+verified.Fingerprint] = now + nonceWindow
	claims := verified.Claims
	if claims.Lkh != s.keyHash {
		return problem("invalid_license_key", now)
	}
	existing := s.state.find(s.config.Product, s.config.License, verified.JKT)
	isLive := existing != nil && existing.DeactivatedAt == 0
	if isLive {
		isNewer := claims.Epoch > existing.Epoch && claims.Iat > existing.LastIat
		if claims.Takeover && !isNewer || !claims.Takeover && claims.Epoch != existing.Epoch {
			return problem("epoch_conflict", now)
		}
	}
	if !isLive && s.config.InstanceLimitReached {
		return problem("instance_limit_reached", now)
	}
	entry := &activation{ID: RandomID("act"), Product: s.config.Product, License: s.config.License, JKT: verified.JKT}
	status := http.StatusCreated
	if isLive {
		entry, status = existing, http.StatusOK
	}
	entry.JWK, entry.Epoch, entry.LastIat = claims.JWK, claims.Epoch, claims.Iat
	if err := s.issue(entry, now); err != nil {
		return problem("internal_error", now)
	}
	s.state.put(entry)
	if err := s.save(); err != nil {
		return problem("internal_error", now)
	}
	return reply{status: status, body: map[string]any{
		"activationId": entry.ID,
		"bundle":       entry.Bundle,
		"renewAfter":   s.renewAfter(entry, now),
		"serverTime":   timestamp(now),
	}}
}

func (s *Server) challenge(now int64) reply {
	nonce := make([]byte, nonceBytes)
	_, _ = rand.Read(nonce)
	return reply{status: http.StatusOK, body: map[string]any{
		"nonce":      base64.RawURLEncoding.EncodeToString(nonce),
		"serverTime": timestamp(now),
		"expiresIn":  nonceWindow,
	}}
}

func (s *Server) signed(route string, r *http.Request, body []byte, now int64) reply {
	headers, err := format.ReadInstanceRequestHeaders(r.Header)
	if err != nil {
		return problem("invalid_signature", now)
	}
	entry := s.state.find(s.config.Product, headers.License, headers.JKT)
	if entry == nil {
		return problem("activation_not_found", now)
	}
	verified, err := format.VerifyInstanceRequest(format.VerifyInstanceRequestInput{
		Method: r.Method, URL: r.URL.RequestURI(), Body: body, Headers: r.Header, JWK: entry.JWK, Now: now,
	})
	if err != nil {
		return rejected(err, now)
	}
	nonce := "nonce:" + verified.JKT + ":" + verified.Nonce
	if _, ok := s.seen[nonce]; ok {
		return problem("replayed_request", now)
	}
	s.seen[nonce] = now + nonceWindow
	if route == "deactivate" {
		return s.deactivate(entry, verified.Epoch, now)
	}
	answer := s.checkIn(route, entry, verified.Epoch, now)
	if entry.DeactivatedAt == 0 && verified.Epoch == entry.Epoch {
		entry.LastIat = max(entry.LastIat, verified.Timestamp)
	}
	if err := s.save(); err != nil {
		return problem("internal_error", now)
	}
	return answer
}

func (s *Server) deactivate(entry *activation, epoch int64, now int64) reply {
	at := now
	switch {
	case entry.DeactivatedAt != 0:
		at = entry.DeactivatedAt
	case epoch == entry.Epoch:
		entry.DeactivatedAt = now
		if err := s.save(); err != nil {
			return problem("internal_error", now)
		}
	}
	return reply{status: http.StatusOK, body: map[string]any{"deactivatedAt": timestamp(at)}}
}

func (s *Server) checkIn(route string, entry *activation, epoch int64, now int64) reply {
	body := map[string]any{"changed": false, "renewAfter": s.renewAfter(nil, now), "serverTime": timestamp(now)}
	verdict := func(status string, reason string) reply {
		body["serverStatus"], body["reason"] = status, reason
		return reply{status: http.StatusOK, body: body}
	}
	switch {
	case entry.DeactivatedAt != 0 && s.config.Revoked:
		return verdict("revoked", "revoked")
	case entry.DeactivatedAt != 0:
		return verdict("ended", "deactivated")
	case epoch < entry.Epoch:
		body["serverEpoch"] = entry.Epoch
		return verdict("revoked", "superseded")
	case epoch > entry.Epoch:
		return verdict("active", "epoch_conflict")
	case s.config.Revoked:
		return verdict("revoked", "revoked")
	}
	isDue := now >= entry.RenewAt || entry.Settings != s.settings
	if route == "refresh" {
		if isDue {
			if err := s.issue(entry, now); err != nil {
				return problem("internal_error", now)
			}
		}
		body["bundle"] = entry.Bundle
	}
	body["serverStatus"], body["changed"], body["renewAfter"] = "active", isDue, s.renewAfter(entry, now)
	return reply{status: http.StatusOK, body: body}
}
