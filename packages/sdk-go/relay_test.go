package marquekey

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"marquekey.com/go/format"
)

type fakeRelay struct {
	server  *testServer
	url     string
	mu      sync.Mutex
	isReady bool
	calls   []relayCall
	keeps   string
}

type relayCall struct {
	path      string
	signature string
	request   string
}

func startFakeRelay(t *testing.T, server *testServer) *fakeRelay {
	t.Helper()
	relay := &fakeRelay{server: server}
	http := httptest.NewServer(relay)
	t.Cleanup(http.Close)
	relay.url = http.URL
	return relay
}

func (r *fakeRelay) reply(w http.ResponseWriter, status int, body map[string]any) {
	body["relay"] = true
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (r *fakeRelay) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if request.Method == http.MethodGet {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	data, _ := io.ReadAll(request.Body)
	var body struct {
		Request string `json:"request"`
	}
	_ = json.Unmarshal(data, &body)
	r.calls = append(r.calls, relayCall{path: request.URL.Path, signature: request.Header.Get(format.HeaderInstanceSignature), request: body.Request})
	now := r.server.clock.now().Unix()
	switch {
	case strings.HasSuffix(request.URL.Path, "/"+routeActivate) && !r.isReady:
		r.reply(w, http.StatusConflict, map[string]any{"code": "activation_queued", "message": "queued", "nextStep": "export", "docUrl": docURLBase + "activation_queued"})
	case strings.HasSuffix(request.URL.Path, "/"+routeActivate):
		verified, err := format.VerifyActivationRequest(body.Request, format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelNetwork, Now: now})
		if err != nil {
			r.reply(w, http.StatusBadRequest, map[string]any{})
			return
		}
		answer := r.server.timestamps(now)
		answer["activationId"], answer["bundle"] = "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M", r.server.sign(verified.JKT, "")
		r.reply(w, http.StatusOK, answer)
	case strings.HasSuffix(request.URL.Path, "/"+routeDeactivate):
		r.reply(w, http.StatusOK, map[string]any{"deactivatedAt": time.Unix(now, 0).UTC().Format(time.RFC3339)})
	default:
		answer := r.server.timestamps(now)
		answer["serverStatus"], answer["changed"] = serverStatusActive, false
		if r.keeps != "" {
			answer["req"] = fingerprintOfToken(r.keeps)
		}
		r.reply(w, http.StatusOK, answer)
	}
}

func (r *fakeRelay) lastCall(t *testing.T) relayCall {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.calls) == 0 {
		t.Fatal("the relay got no call")
	}
	return r.calls[len(r.calls)-1]
}

func typOf(t *testing.T, token string) string {
	t.Helper()
	header, _, _ := strings.Cut(token, ".")
	data, err := decodeBase64(header)
	if err != nil {
		t.Fatal(err)
	}
	var fields struct {
		Typ string `json:"typ"`
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}
	return fields.Typ
}

func decodeBase64(text string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(text)
}

func relayedLicense(t *testing.T, server *testServer, relay *fakeRelay, storage Storage) *License {
	t.Helper()
	cfg := server.config(storage)
	cfg.Server = relay.url
	license, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	return license
}

func TestRelayQueuedActivationKeepsTheMarkAndTheNextTryInstalls(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	storage := MemoryStorage()
	license := relayedLicense(t, server, relay, storage)
	err := license.Activate(context.Background(), testLicenseKey)
	if codeOf(err) != "activation_queued" {
		t.Fatalf("error %v", err)
	}
	if savedOf(t, storage)["relay"] != relay.url || license.State() != StateUnlicensed {
		t.Fatalf("saved %v state %s", savedOf(t, storage)["relay"], license.State())
	}
	relay.isReady = true
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if license.State() != StateValid {
		t.Fatalf("state %s", license.State())
	}
}

func TestRelayRefreshIsASignedRequestInTheBodyAndNeverReachesTheSrc(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	relay.isReady = true
	license := relayedLicense(t, server, relay, MemoryStorage())
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if err := license.Refresh(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	call := relay.lastCall(t)
	if call.path != "/v1/instance/refresh" || call.signature != "" || typOf(t, call.request) != format.TypRefreshRequest {
		t.Fatalf("call %+v", call)
	}
	if server.count(routeRefresh) != 0 {
		t.Fatal("the instance called the src of the document")
	}
}

func TestRelayKeepsTheUsageInEveryRequest(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	relay.isReady = true
	license := relayedLicense(t, server, relay, MemoryStorage())
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	license.ReportUsage(map[LimitKey]int64{"seats": 3})
	for range 2 {
		if err := license.Refresh(context.Background(), ""); err != nil {
			t.Fatal(err)
		}
	}
	_, payload, _ := strings.Cut(relay.lastCall(t).request, ".")
	payload, _, _ = strings.Cut(payload, ".")
	data, err := decodeBase64(payload)
	if err != nil || !strings.Contains(string(data), `"seats":3`) {
		t.Fatalf("payload %s %v", data, err)
	}
}

func TestRelayDeactivateDropsTheDocumentAndHandsARequestToTheRelay(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	relay.isReady = true
	storage := MemoryStorage()
	license := relayedLicense(t, server, relay, storage)
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if err := license.Deactivate(context.Background()); err != nil {
		t.Fatal(err)
	}
	call := relay.lastCall(t)
	saved := savedOf(t, storage)
	if call.path != "/v1/instance/deactivate" || typOf(t, call.request) != format.TypDeactivationRequest {
		t.Fatalf("call %+v", call)
	}
	if saved["bundle"] != nil || saved["pendingDeactivation"] != nil || saved["relay"] != relay.url {
		t.Fatalf("saved %v", saved)
	}
}

func TestAnotherInstallationServerLeavesRelayMode(t *testing.T) {
	saved := &savedState{Server: "https://a.example", Relay: "https://b.example"}
	if relayOf(saved, "") != "" {
		t.Fatal("the mark belongs to another server")
	}
	saved.Relay = saved.Server
	if relayOf(saved, "") != saved.Server {
		t.Fatal("the mark belongs to this server")
	}
	if next := withRelay(saved, saved.Server, false); next == nil || next.Relay != "" {
		t.Fatalf("next %+v", next)
	}
}
