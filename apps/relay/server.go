package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"marquekey.com/go/format"
)

const (
	kindActivation    = "activation"
	kindRefresh       = "refresh"
	kindDeactivation  = "deactivation"
	statusActive      = "active"
	reasonExpired     = "request_expired"
	codeQueued        = "activation_queued"
	codeNotFound      = "activation_not_found"
	codeInvalid       = "invalid_request"
	codeNotLicensed   = "feature_not_licensed"
	codeMismatch      = "license_mismatch"
	codeUnknown       = "unknown_product"
	codeModeMismatch  = "mode_mismatch"
	codeClockSkew     = "clock_skew"
	codeInternal      = "internal_error"
	codeFull          = "service_unavailable"
	codeRouteNotFound = "not_found"
	docURLBase        = "https://docs.marquekey.com/errors/"
	bodyMaxBytes      = 128 << 10
	timestampLayout   = "2006-01-02T15:04:05.000Z"
	headerTimeout     = 10 * time.Second
	requestTimeout    = 30 * time.Second
)

type relay struct {
	store  *store
	config config
	key    ed25519.PrivateKey
	now    func() time.Time
}

type problem struct {
	Status     int    `json:"-"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	DocURL     string `json:"docUrl"`
	NextStep   string `json:"nextStep"`
	ServerTime string `json:"serverTime,omitempty"`
	Relay      bool   `json:"relay"`
}

func (p *problem) Error() string {
	return p.Code + ": " + p.Message
}

func statusOf(code string) int {
	if status, ok := catalogStatuses[code]; ok {
		return status
	}
	return http.StatusConflict
}

func problemOf(code, message, nextStep string) *problem {
	return &problem{Status: statusOf(code), Code: code, Message: message, DocURL: docURLBase + code, NextStep: nextStep, Relay: true}
}

func invalidRequest(cause string) *problem {
	return problemOf(codeInvalid, "The request is not valid: "+cause, "Update the SDK of this instance")
}

func notFound() *problem {
	return problemOf(codeNotFound, "This relay has no document for this instance", "Activate the instance against this relay")
}

func queued() *problem {
	return problemOf(codeQueued, "The activation is queued in the relay", "Export the relay, upload the file and import the answer, then activate again")
}

func refused(code string) *problem {
	return problemOf(code, "The license server refused the activation: "+code, "Ask the vendor about this license")
}

func (r *relay) timestamp(at time.Time) string {
	return at.UTC().Format(timestampLayout)
}

func (r *relay) unixNow() int64 {
	return r.now().Unix()
}

func (r *relay) failureOf(err error) *problem {
	var formatErr *format.Error
	if !errors.As(err, &formatErr) {
		return problemOf(codeInternal, "The relay failed", "Check the state folder of the relay")
	}
	switch formatErr.Code {
	case format.ErrExpiredRequest:
		failure := problemOf(codeClockSkew, "The clock of the instance and the relay differ", "Sync the time (NTP)")
		failure.ServerTime = r.timestamp(r.now())
		return failure
	case format.ErrWrongAudience:
		return problemOf(codeUnknown, "This relay serves another product", "Check the relay configured as server")
	case format.ErrModeMismatch:
		return problemOf(codeModeMismatch, "This relay serves another mode", "Check the relay configured as server")
	}
	return invalidRequest(string(formatErr.Code))
}

func requestHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func fingerprintOf(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func pendingOf(token, kind string, iat int64) *pendingRequest {
	return &pendingRequest{Token: token, Kind: kind, Iat: iat, Hash: requestHash(token)}
}

type signedBody struct {
	Request string `json:"request"`
}

func readRequest(w http.ResponseWriter, request *http.Request) (string, *problem) {
	data, err := io.ReadAll(http.MaxBytesReader(w, request.Body, bodyMaxBytes))
	if err != nil {
		return "", invalidRequest("the body is too large")
	}
	var body signedBody
	if json.Unmarshal(data, &body) != nil || body.Request == "" {
		return "", invalidRequest("this relay needs the signed request in the body")
	}
	return body.Request, nil
}

func (r *relay) hasRoom() (bool, error) {
	count, err := r.store.instanceCount()
	return count < r.config.MaxInstances, err
}

func (r *relay) activate(token string) (any, *problem) {
	verified, err := format.VerifyActivationRequest(token, format.ActivationRequestOptions{
		Product: r.config.ProductID,
		Mode:    r.config.DocumentMode,
		Channel: format.ChannelNetwork,
		Now:     r.unixNow(),
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	claims := verified.Claims
	credential := claims.Lkh + claims.Alc
	var answer any
	var failure *problem
	err = r.store.locked(func() error {
		record, err := r.store.activation(verified.JKT, credential)
		if err != nil {
			return err
		}
		if record == nil {
			record = &activationRecord{Jkt: verified.JKT, Credential: credential}
		}
		answer, failure, err = r.settleActivation(record, token, claims)
		return err
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	return answer, failure
}

func (r *relay) settleActivation(record *activationRecord, token string, claims format.ActivationRequestClaims) (any, *problem, error) {
	if record.Code != "" && record.Code != reasonExpired && !claims.Takeover {
		return nil, refused(record.Code), r.store.dropActivation(record)
	}
	if record.Sub != "" && !claims.Takeover {
		document, err := r.store.instance(record.Sub, record.Jkt)
		if err != nil {
			return nil, nil, err
		}
		if document != nil && document.Bundle != "" {
			document.DeliveredIat = document.Iat
			now := r.now()
			answer := map[string]any{
				"activationId": record.ActivationID,
				"bundle":       document.Bundle,
				"renewAfter":   r.timestamp(now.Add(time.Duration(r.config.RenewSeconds) * time.Second)),
				"serverTime":   r.timestamp(now),
				"relay":        true,
			}
			return answer, nil, r.store.saveInstance(document)
		}
	}
	isSent := record.Pending != nil && record.Pending.ExportedAt != 0 && !claims.Takeover
	if isSent {
		return nil, queued(), nil
	}
	if record.Sub == "" && record.Pending == nil {
		hasRoom, err := r.hasRoom()
		if err != nil {
			return nil, nil, err
		}
		if !hasRoom {
			return nil, problemOf(codeFull, "The relay is full", "Export the relay or raise airgapped.relayMaxInstances"), nil
		}
	}
	record.Code, record.ClosedAt = "", 0
	record.Pending = pendingOf(token, kindActivation, claims.Iat)
	if err := r.store.saveActivation(record); err != nil {
		return nil, nil, err
	}
	return nil, queued(), nil
}

func (r *relay) checkIn(token string, withBundle bool) (any, *problem) {
	verified, err := format.VerifyRefreshRequest(token, format.RefreshRequestOptions{
		Product: r.config.ProductID,
		Channel: format.ChannelNetwork,
		Now:     r.unixNow(),
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	claims := verified.Claims
	if !r.config.serves(claims.Sub) {
		return nil, problemOf(codeMismatch, "This relay does not serve this license", "Add the license to the relay or use another relay")
	}
	var answer map[string]any
	var failure *problem
	err = r.store.locked(func() error {
		record, err := r.store.instance(claims.Sub, verified.JKT)
		if err != nil {
			return err
		}
		if record == nil || record.Bundle == "" {
			failure = notFound()
			return nil
		}
		now := r.now()
		answer = map[string]any{
			"serverStatus": statusActive,
			"changed":      record.Iat > record.DeliveredIat,
			"renewAfter":   r.timestamp(now.Add(time.Duration(r.config.RenewSeconds) * time.Second)),
			"serverTime":   r.timestamp(now),
			"relay":        true,
		}
		switch {
		case record.RequestExpired:
			answer["reason"] = reasonExpired
			record.RequestExpired = false
		case record.Reason != "":
			answer["reason"] = record.Reason
		}
		if withBundle {
			answer["bundle"] = record.Bundle
			record.DeliveredIat = record.Iat
		}
		record.queue(pendingOf(token, kindRefresh, claims.Iat))
		answer["req"] = fingerprintOf(record.Pending.Token)
		return r.store.saveInstance(record)
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	if failure != nil {
		return nil, failure
	}
	return answer, nil
}

func (r *relay) deactivate(token string) (any, *problem) {
	verified, err := format.VerifyDeactivationRequest(token, format.DeactivationRequestOptions{
		Product: r.config.ProductID,
		Channel: format.ChannelNetwork,
		Now:     r.unixNow(),
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	claims := verified.Claims
	var failure *problem
	err = r.store.locked(func() error {
		record, err := r.store.instance(claims.Sub, verified.JKT)
		if err != nil {
			return err
		}
		if record == nil {
			failure = notFound()
			return nil
		}
		record.Bundle = ""
		record.queue(pendingOf(token, kindDeactivation, claims.Iat))
		return r.store.saveInstance(record)
	})
	if err != nil {
		return nil, r.failureOf(err)
	}
	if failure != nil {
		return nil, failure
	}
	return map[string]any{"deactivatedAt": r.timestamp(r.now()), "relay": true}, nil
}

func (r *relay) revocationList(request *http.Request) (string, *problem) {
	query := request.URL.Query()
	if query.Get("aud") != r.config.ProductID || query.Get("mod") != string(r.config.DocumentMode) {
		return "", problemOf(codeUnknown, "This relay serves another product", "Check the relay configured as server")
	}
	var text string
	err := r.store.locked(func() error {
		stored, err := r.store.revocations()
		if err != nil {
			return err
		}
		roots := make([]string, 0, len(stored))
		for kid := range stored {
			roots = append(roots, kid)
		}
		slices.Sort(roots)
		tokens := make([]string, 0, len(roots))
		for _, kid := range roots {
			tokens = append(tokens, stored[kid].Token)
		}
		text = strings.Join(tokens, "\n")
		return nil
	})
	if err != nil {
		return "", r.failureOf(err)
	}
	return text, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeProblem(w http.ResponseWriter, failure *problem) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(failure.Status)
	_ = json.NewEncoder(w).Encode(failure)
}

func (r *relay) signed(handle func(token string) (any, *problem)) http.HandlerFunc {
	return func(w http.ResponseWriter, request *http.Request) {
		token, failure := readRequest(w, request)
		if failure != nil {
			writeProblem(w, failure)
			return
		}
		answer, failure := handle(token)
		if failure != nil {
			writeProblem(w, failure)
			return
		}
		writeJSON(w, http.StatusOK, answer)
	}
}

func (r *relay) handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("POST /v1/instance/activate", r.signed(r.activate))
	mux.Handle("POST /v1/instance/refresh", r.signed(func(token string) (any, *problem) { return r.checkIn(token, true) }))
	mux.Handle("POST /v1/instance/heartbeat", r.signed(func(token string) (any, *problem) { return r.checkIn(token, false) }))
	mux.Handle("POST /v1/instance/deactivate", r.signed(r.deactivate))
	mux.HandleFunc("GET /v1/instance/revocations", func(w http.ResponseWriter, request *http.Request) {
		text, failure := r.revocationList(request)
		if failure != nil {
			writeProblem(w, failure)
			return
		}
		if text == "" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = io.WriteString(w, text)
	})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeProblem(w, problemOf(codeRouteNotFound, "A relay does not serve this call", "This call needs a network path to the license server"))
	})
	return mux
}

func runServe(parsed options, stderr io.Writer) error {
	opened, err := openRelay(parsed)
	if err != nil {
		return err
	}
	if (parsed.tlsCert == "") != (parsed.tlsKey == "") {
		return errors.New("--tls-cert and --tls-key go together")
	}
	server := &http.Server{
		Addr:              parsed.listen,
		Handler:           opened.handler(),
		ReadHeaderTimeout: headerTimeout,
		ReadTimeout:       requestTimeout,
		WriteTimeout:      requestTimeout,
	}
	fmt.Fprintf(stderr, "marquekey-relay %s listening on %s\n", opened.config.RelayID, parsed.listen)
	if parsed.tlsCert != "" {
		return server.ListenAndServeTLS(parsed.tlsCert, parsed.tlsKey)
	}
	return server.ListenAndServe()
}
