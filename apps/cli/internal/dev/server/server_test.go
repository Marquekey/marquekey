package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"marquekey.com/go/format"
)

const (
	product    = "prod_server_test"
	license    = "lic_dev"
	licenseKey = "mk_lic_dev_test"
)

type harness struct {
	t      *testing.T
	config Config
	server *Server
	stop   context.CancelFunc
	done   chan struct{}
}

func newConfig(t *testing.T) Config {
	t.Helper()
	dir := t.TempDir()
	return Config{
		Product:    product,
		License:    license,
		LicenseKey: licenseKey,
		Settings:   "settings",
		Lifetime:   3600,
		Sign: func(instance string, source string, now int64) (string, error) {
			return "mkb1~" + instance + "~" + strconv.FormatInt(now, 10), nil
		},
		Store: profiles.Store{Dir: dir, GOOS: runtime.GOOS},
		Path:  filepath.Join(dir, FileName),
		Now:   time.Now,
	}
}

func run(t *testing.T, config Config) *harness {
	t.Helper()
	server, err := Listen(config, 0)
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	h := &harness{t: t, config: config, server: server, stop: stop, done: make(chan struct{})}
	go func() {
		defer close(h.done)
		_ = server.Serve(ctx)
	}()
	t.Cleanup(h.close)
	return h
}

func (h *harness) close() {
	h.stop()
	<-h.done
}

type answer struct {
	status int
	body   map[string]any
}

func (h *harness) send(method string, path string, body []byte, headers map[string]string) answer {
	h.t.Helper()
	request, _ := http.NewRequest(method, h.server.URL+path, bytes.NewReader(body))
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		h.t.Fatal(err)
	}
	defer response.Body.Close()
	decoded := map[string]any{}
	_ = json.NewDecoder(response.Body).Decode(&decoded)
	return answer{status: response.StatusCode, body: decoded}
}

type instance struct {
	key *format.SeedKey
}

func newInstance() instance {
	seed, _, _ := format.GenerateSigningKey()
	key, _ := format.ParseSeed(seed)
	return instance{key: key}
}

func (i instance) activate(h *harness, key string, epoch int64, takeover bool) answer {
	h.t.Helper()
	created, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
		CreateRequestInput: format.CreateRequestInput{Key: i.key, Product: product, Now: time.Now().Unix()},
		Mode:               format.ModeTest,
		Credential:         format.LicenseCredential{LicenseKey: key},
		Epoch:              epoch,
		Takeover:           takeover,
	})
	if err != nil {
		h.t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]string{"request": created.Token})
	return h.send(http.MethodPost, "/v1/instance/activate", body, nil)
}

func (i instance) signed(h *harness, route string, epoch int64, at int64, nonce string) answer {
	h.t.Helper()
	body := []byte("{}")
	headers, err := format.SignInstanceRequest(format.SignInstanceRequestInput{
		Method: http.MethodPost, URL: h.server.URL + "/v1/instance/" + route, Body: body,
		License: license, Epoch: epoch, Key: i.key, Now: at, Nonce: nonce,
	})
	if err != nil {
		h.t.Fatal(err)
	}
	return h.send(http.MethodPost, "/v1/instance/"+route, body, headers)
}

func expect(t *testing.T, got answer, status int, fields map[string]any) {
	t.Helper()
	if got.status != status {
		t.Fatalf("status %d, want %d: %v", got.status, status, got.body)
	}
	for name, want := range fields {
		if got.body[name] != want {
			t.Fatalf("%s = %v, want %v: %v", name, got.body[name], want, got.body)
		}
	}
}

func TestItListensOnlyOnLoopback(t *testing.T) {
	h := run(t, newConfig(t))
	_, port, _ := net.SplitHostPort(h.server.listener.Addr().String())
	if host, _, _ := net.SplitHostPort(h.server.listener.Addr().String()); host != Host {
		t.Fatalf("listening on %s", host)
	}
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, address := range addresses {
		network, ok := address.(*net.IPNet)
		if !ok || network.IP.IsLoopback() || network.IP.IsLinkLocalUnicast() {
			continue
		}
		checked++
		connection, err := net.DialTimeout("tcp", net.JoinHostPort(network.IP.String(), port), time.Second)
		if err == nil {
			connection.Close()
			t.Fatalf("%s:%s accepted a connection", network.IP, port)
		}
	}
	if checked == 0 {
		t.Skip("this machine has no address outside loopback")
	}
}

func TestActivationsSurviveARestartAndResetDeletesThem(t *testing.T) {
	config := newConfig(t)
	first := run(t, config)
	app := newInstance()
	expect(t, app.activate(first, "mk_lic_dev_other", 0, false), http.StatusUnauthorized, map[string]any{"code": "invalid_license_key"})
	activated := app.activate(first, licenseKey, 0, false)
	expect(t, activated, http.StatusCreated, nil)
	first.close()

	second := run(t, config)
	expect(t, app.activate(second, licenseKey, 0, false), http.StatusOK, map[string]any{"activationId": activated.body["activationId"]})
	expect(t, app.signed(second, "refresh", 0, time.Now().Unix(), ""), http.StatusOK, map[string]any{"serverStatus": "active", "changed": false})
	second.close()

	removed, err := Reset(config.Path)
	if err != nil || !removed {
		t.Fatalf("reset: %v %v", removed, err)
	}
	third := run(t, config)
	expect(t, app.signed(third, "refresh", 0, time.Now().Unix(), ""), http.StatusNotFound, map[string]any{"code": "activation_not_found"})
}

func TestSignedRequestsRejectReplaysAndAnswerSkewWithServerTime(t *testing.T) {
	config := newConfig(t)
	config.ClockSkew = 1000
	h := run(t, config)
	app := newInstance()
	at := time.Now().Unix() + 1000
	expect(t, app.activate(h, licenseKey, 0, false), http.StatusUnauthorized, map[string]any{"code": "clock_skew"})
	expect(t, app.signed(h, "heartbeat", 0, at, ""), http.StatusNotFound, map[string]any{"code": "activation_not_found"})

	h.close()
	config.ClockSkew = 0
	h = run(t, config)
	expect(t, app.activate(h, licenseKey, 0, false), http.StatusCreated, nil)
	h.close()
	config.ClockSkew = 1000
	h = run(t, config)
	skewed := app.signed(h, "heartbeat", 0, time.Now().Unix(), "")
	expect(t, skewed, http.StatusUnauthorized, map[string]any{"code": "clock_skew"})
	serverTime, _ := time.Parse(time.RFC3339, skewed.body["serverTime"].(string))
	if drift := serverTime.Unix() - time.Now().Unix(); drift < 990 || drift > 1010 {
		t.Fatalf("serverTime is %ds ahead", drift)
	}
	nonce := "AAAAAAAAAAAAAAAAAAAAAA"
	expect(t, app.signed(h, "heartbeat", 0, at, nonce), http.StatusOK, map[string]any{"serverStatus": "active"})
	expect(t, app.signed(h, "heartbeat", 0, at, nonce), http.StatusUnauthorized, map[string]any{"code": "replayed_request"})
}

func TestEpochTakeoverAndDeactivationFollowTheProtocol(t *testing.T) {
	h := run(t, newConfig(t))
	app := newInstance()
	now := time.Now().Unix()
	expect(t, app.activate(h, licenseKey, 0, false), http.StatusCreated, nil)
	expect(t, app.activate(h, licenseKey, 1, false), http.StatusConflict, map[string]any{"code": "epoch_conflict"})
	expect(t, app.signed(h, "refresh", 1, now, ""), http.StatusOK, map[string]any{"serverStatus": "active", "reason": "epoch_conflict"})
	time.Sleep(1100 * time.Millisecond)
	expect(t, app.activate(h, licenseKey, 1, true), http.StatusOK, nil)
	expect(t, app.signed(h, "refresh", 0, now, ""), http.StatusOK, map[string]any{"serverStatus": "revoked", "reason": "superseded", "serverEpoch": float64(1)})
	expect(t, app.signed(h, "deactivate", 0, now, ""), http.StatusOK, nil)
	expect(t, app.signed(h, "refresh", 1, now, ""), http.StatusOK, map[string]any{"serverStatus": "active"})
	expect(t, app.signed(h, "deactivate", 1, now, ""), http.StatusOK, nil)
	expect(t, app.signed(h, "refresh", 1, now, ""), http.StatusOK, map[string]any{"serverStatus": "ended", "reason": "deactivated"})
}

func TestFlagsShapeTheAnswers(t *testing.T) {
	config := newConfig(t)
	config.InstanceLimitReached = true
	h := run(t, config)
	expect(t, newInstance().activate(h, licenseKey, 0, false), http.StatusConflict, map[string]any{"code": "instance_limit_reached"})
	expect(t, h.send(http.MethodGet, "/v1/instance/challenge", nil, nil), http.StatusOK, map[string]any{"expiresIn": float64(nonceWindow)})
	expect(t, h.send(http.MethodGet, "/v1/instance/revocations?aud="+product+"&mod=test", nil, nil), http.StatusNoContent, nil)
	h.close()

	config.InstanceLimitReached, config.ServerDown = false, true
	h = run(t, config)
	expect(t, newInstance().activate(h, licenseKey, 0, false), http.StatusServiceUnavailable, map[string]any{"code": "service_unavailable"})
	h.close()

	config.ServerDown, config.Revoked = false, true
	h = run(t, config)
	app := newInstance()
	expect(t, app.activate(h, licenseKey, 0, false), http.StatusCreated, nil)
	expect(t, app.signed(h, "refresh", 0, time.Now().Unix(), ""), http.StatusOK, map[string]any{"serverStatus": "revoked", "reason": "revoked"})
}
