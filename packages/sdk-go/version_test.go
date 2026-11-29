package marquekey

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func payloadVersionOf(t *testing.T, token string) any {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("not a compact JWS: %s", token)
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	return payload["version"]
}

func lastBody(server *testServer, route string) string {
	server.mu.Lock()
	defer server.mu.Unlock()
	bodies := server.bodies[route]
	if len(bodies) == 0 {
		return ""
	}
	return bodies[len(bodies)-1]
}

func TestTheConfiguredProductVersionTravelsInActivationRefreshAndOfflineRequests(t *testing.T) {
	server := newTestServer(t)
	cfg := server.config(MemoryStorage())
	cfg.Version = "2.4.0"
	license := server.activated(t, cfg)
	var activation struct {
		Request string `json:"request"`
	}
	if err := json.Unmarshal([]byte(lastBody(server, routeActivate)), &activation); err != nil {
		t.Fatal(err)
	}
	if got := payloadVersionOf(t, activation.Request); got != "2.4.0" {
		t.Fatalf("activation version %v", got)
	}
	if err := license.Refresh(context.Background(), "manual"); err != nil {
		t.Fatal(err)
	}
	if body := lastBody(server, routeRefresh); body != `{"version":"2.4.0"}` {
		t.Fatalf("refresh body %s", body)
	}
	file, err := license.OfflineRequest(offlineRefresh)
	if err != nil {
		t.Fatal(err)
	}
	if got := payloadVersionOf(t, file); got != "2.4.0" {
		t.Fatalf("offline refresh version %v", got)
	}
}

func TestWithoutAVersionTheCallsCarryNone(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	var activation struct {
		Request string `json:"request"`
	}
	if err := json.Unmarshal([]byte(lastBody(server, routeActivate)), &activation); err != nil {
		t.Fatal(err)
	}
	if got := payloadVersionOf(t, activation.Request); got != nil {
		t.Fatalf("activation version %v", got)
	}
	if err := license.Refresh(context.Background(), "manual"); err != nil {
		t.Fatal(err)
	}
	if body := lastBody(server, routeRefresh); body != `{}` {
		t.Fatalf("refresh body %s", body)
	}
}

func TestAVersionOutsideTheContractIsInvalidConfig(t *testing.T) {
	server := newTestServer(t)
	for _, version := range []string{strings.Repeat("v", 65), "2.0.0\n", "2.0.0é"} {
		cfg := server.config(MemoryStorage())
		cfg.Version = version
		var failure *Error
		if _, err := Load(context.Background(), cfg); !errors.As(err, &failure) || failure.Code != CodeInvalidConfig || failure.Cause != "Version" {
			t.Errorf("%q: %v", version, err)
		}
	}
}
