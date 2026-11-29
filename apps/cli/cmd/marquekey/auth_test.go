package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

type instance struct {
	server            *httptest.Server
	minimumCliVersion string
	serverVersion     string
	requests          atomic.Int32
	keys              map[string]string
	routes            map[string]any
}

func credentialFor(token string, serverVersion string) map[string]any {
	mode := "test"
	if strings.HasPrefix(token, "mk_sk_live_") {
		mode = "live"
	}
	expires := time.Now().Add(60 * 24 * time.Hour).UTC().Format(time.RFC3339)
	return map[string]any{
		"kind":          "api_key",
		"serverVersion": serverVersion,
		"user":          map[string]string{"id": "usr_1", "name": "Ana", "email": "ana@example.com"},
		"vendor":        map[string]string{"id": "ven_1", "name": "Example", "slug": "example"},
		"role":          "developer",
		"mode":          mode,
		"modeMax":       nil,
		"expiresAt":     expires,
		"keyDetail":     map[string]any{"id": "key_1", "name": "laptop", "keyPrefix": token[:min(len(token), 15)], "scopes": []string{"products:read"}, "expiresAt": expires},
	}
}

func newInstance(t *testing.T) *instance {
	t.Helper()
	fake := &instance{minimumCliVersion: "0.0.1", serverVersion: "1.0.0", keys: map[string]string{
		"mk_sk_test_good": "ok", "mk_sk_live_good": "ok", "mk_sk_test_revoked": "credential_revoked", "mk_sk_test_expired": "credential_expired",
	}}
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fake.requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch r.URL.Path {
		case "/v1/cli":
			_ = json.NewEncoder(w).Encode(map[string]any{"api": "v1", "minimumCliVersion": fake.minimumCliVersion, "install": nil})
		case "/v1/credentials/current":
			state, ok := fake.keys[token]
			if !ok {
				problem(w, http.StatusUnauthorized, "credential_invalid")
				return
			}
			if state != "ok" {
				problem(w, http.StatusUnauthorized, state)
				return
			}
			_ = json.NewEncoder(w).Encode(credentialFor(token, fake.serverVersion))
		default:
			body, ok := fake.routes[r.URL.Path]
			if !ok {
				problem(w, http.StatusNotFound, "not_found")
				return
			}
			_ = json.NewEncoder(w).Encode(body)
		}
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

func (h *harness) config(t *testing.T) *profiles.Config {
	t.Helper()
	config, err := profiles.Store{Dir: filepath.Join(h.home, ".config", "marquekey"), GOOS: "linux"}.Load()
	if err != nil {
		t.Fatal(err)
	}
	return config
}

func TestLoginWithATestKeyShowsFourStepsAndSavesTheProfile(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	result := h.run(t, terminals{}, "mk_sk_test_good\n", "auth", "login", "--url", fake.server.URL+"/dashboard", "--token-stdin")
	if result.code != 0 {
		t.Fatalf("exit %d: %s %s", result.code, result.stdout, result.stderr)
	}
	steps, _ := result.document(t)["result"].(map[string]any)["steps"].([]any)
	if len(steps) != 4 {
		t.Fatalf("steps = %v", steps)
	}
	access, _ := steps[3].(map[string]any)["detail"].(string)
	if !strings.Contains(access, "developer of example") || !strings.Contains(access, "test mode key") {
		t.Fatalf("access = %q", access)
	}
	config := h.config(t)
	name := strings.TrimPrefix(fake.server.URL, "http://")
	profile := config.Profiles[name]
	if config.Current != name || profile == nil || profile.URL != fake.server.URL || profile.Credential.Storage != profiles.StorageKeychain || profile.Credential.Prefix != "mk_sk_test_" {
		t.Fatalf("config = %+v %+v", config, profile)
	}
	if h.keyring.values["marquekey/"+name] != "mk_sk_test_good" {
		t.Fatal("the token is not in the keychain")
	}
	if data, _ := os.ReadFile(filepath.Join(h.home, ".config", "marquekey", "config.json")); strings.Contains(string(data), "mk_sk_test_good") {
		t.Fatal("the token is in config.json")
	}
	status := h.run(t, terminals{}, "", "auth", "status")
	if status.code != 0 || status.document(t)["ok"] != true {
		t.Fatalf("status: %d %s", status.code, status.stdout)
	}
}

func TestLoginWithALiveKeyReportsLiveMode(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	result := h.run(t, terminals{}, "mk_sk_live_good", "auth", "login", "--url", fake.server.URL, "--token-stdin", "--profile", "prod")
	if result.code != 0 || !strings.Contains(result.stdout, "live mode key") {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	if h.config(t).Profiles["prod"].Credential.Prefix != "mk_sk_live_" {
		t.Fatalf("profile = %+v", h.config(t).Profiles["prod"])
	}
}

func TestATokenThatIsNotAMarquekeyKeyIsNeverSent(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	result := h.run(t, terminals{}, "ghp_somethingelse", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if result.code != 3 || result.errorCode(t) != "credential_invalid" {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	if fake.requests.Load() != 1 {
		t.Fatalf("requests = %d, only GET /v1/cli is expected", fake.requests.Load())
	}
}

func TestWithoutAKeychainTheTokenGoesToAFileWithAWarning(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	h.keyring.fail = true
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if result.code != 0 || !strings.Contains(result.stdout, "credentials_in_file") {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	info, err := os.Stat(filepath.Join(h.home, ".config", "marquekey", "credentials.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("credentials.json: %v %v", info, err)
	}
	status := h.run(t, terminals{}, "", "auth", "status")
	if status.code != 0 {
		t.Fatalf("status reads the file: %d %s", status.code, status.stdout)
	}
}

func TestAServerThatDoesNotAnswerFailsInReachWithoutAskingForTheToken(t *testing.T) {
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	h := newHarness(t)
	result := h.run(t, interactive, "", "auth", "login", "--url", closed.URL, "--json")
	if result.code != 8 || result.errorCode(t) != "unreachable_connect" || strings.Contains(result.stderr, "Paste") {
		t.Fatalf("exit %d: %s %s", result.code, result.stdout, result.stderr)
	}
	if len(h.config(t).Profiles) != 0 {
		t.Fatal("a profile was saved")
	}
}

func TestAURLThatIsNotAServerFailsInInstance(t *testing.T) {
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	h := newHarness(t)
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", other.URL, "--token-stdin")
	if result.code != 8 || result.errorCode(t) != "not_an_instance" {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
}

func TestAnInvalidRevokedOrExpiredTokenFailsInTokenWithoutSaving(t *testing.T) {
	fake := newInstance(t)
	for token, code := range map[string]string{"mk_sk_test_bad": "credential_invalid", "mk_sk_test_revoked": "credential_revoked", "mk_sk_test_expired": "credential_expired"} {
		h := newHarness(t)
		result := h.run(t, terminals{}, token, "auth", "login", "--url", fake.server.URL, "--token-stdin")
		if result.code != 3 || result.errorCode(t) != code {
			t.Fatalf("%s: exit %d: %s", token, result.code, result.stdout)
		}
		if len(h.config(t).Profiles) != 0 {
			t.Fatalf("%s: a profile was saved", token)
		}
	}
}

func TestACLIOlderThanTheServerAcceptsSavesTheProfileMarkedAndSuggestsUpdate(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	previous := version
	version = "1.0.0"
	defer func() { version = previous }()
	fake.minimumCliVersion = "2.0.0"
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if result.code != 9 || result.errorCode(t) != "incompatible_cli" || !strings.Contains(result.stdout, "update --profile") {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	name := strings.TrimPrefix(fake.server.URL, "http://")
	profile := h.config(t).Profiles[name]
	if profile == nil || profile.Incompatible == nil || *profile.Incompatible != "cli" {
		t.Fatalf("profile = %+v", profile)
	}
	before := fake.requests.Load()
	a := newApp([]string{"marquekey"}, func(name string) string { return h.env[name] }, strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, terminals{stdinFd: -1})
	_, err := auth.Connect(context.Background(), a, auth.Folder{})
	if err == nil || !strings.Contains(err.Error(), "older than the instance") {
		t.Fatalf("connect: %v", err)
	}
	if fake.requests.Load() != before {
		t.Fatal("a command with an incompatible profile called the API")
	}
}

func TestAServerOlderThanTheCLINeedsIsSavedAsIncompatibleServer(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	fake.serverVersion = "0.0.0"
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if result.code != 9 || result.errorCode(t) != "incompatible_server" {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	profile := h.config(t).Profiles[strings.TrimPrefix(fake.server.URL, "http://")]
	if profile == nil || profile.Incompatible == nil || *profile.Incompatible != "server" {
		t.Fatalf("profile = %+v", profile)
	}
}

func TestADevelopmentServerDoesNotBlock(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	fake.serverVersion = "0.0.0-dev"
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if result.code != 0 {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
}

func TestASecondLoginToTheSameServerAsksOrFails(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	name := strings.TrimPrefix(fake.server.URL, "http://")
	if result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin"); result.code != 0 {
		t.Fatalf("first: %s", result.stdout)
	}
	again := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if again.code != 2 || again.errorCode(t) != "profile_exists" {
		t.Fatalf("without a terminal: exit %d %s", again.code, again.stdout)
	}
	asked := h.run(t, interactive, "mk_sk_live_good\nn\n", "auth", "login", "--url", fake.server.URL)
	if asked.code != 0 || !strings.Contains(asked.stderr, "Replace it? [y/N]") {
		t.Fatalf("with a terminal: exit %d %s %s", asked.code, asked.stdout, asked.stderr)
	}
	if h.config(t).Profiles[name+"-example"] == nil || h.keyring.values["marquekey/"+name] != "mk_sk_test_good" {
		t.Fatalf("profiles = %v", h.config(t).Names())
	}
}

func TestLoginOnAnExistingProfileDoesNotAskForTheURL(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	if result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin", "--profile", "prod"); result.code != 0 {
		t.Fatalf("first: %s", result.stdout)
	}
	again := h.run(t, interactive, "mk_sk_live_good\n", "login", "--profile", "prod")
	if again.code != 0 || strings.Contains(again.stderr, "URL of the server") {
		t.Fatalf("exit %d: %s", again.code, again.stderr)
	}
	if h.keyring.values["marquekey/prod"] != "mk_sk_live_good" {
		t.Fatal("the alias login did not replace the token")
	}
}

func TestPlainHTTPIsRefusedExceptForLoopback(t *testing.T) {
	h := newHarness(t)
	result := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", "http://dashboard.example.com", "--token-stdin")
	if result.code != 8 || result.errorCode(t) != "tls_untrusted" {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
}

func TestWithoutATerminalOrFlagsLoginNeedsConfirmation(t *testing.T) {
	h := newHarness(t)
	for _, args := range [][]string{{"auth", "login"}, {"login"}} {
		result := h.run(t, terminals{}, "", args...)
		if result.code != 2 || result.errorCode(t) != "confirmation_required" || !strings.Contains(result.stdout, "--token-stdin") {
			t.Fatalf("%v: exit %d: %s", args, result.code, result.stdout)
		}
	}
	fake := newInstance(t)
	withURL := h.run(t, terminals{}, "", "auth", "login", "--url", fake.server.URL)
	if withURL.code != 2 || withURL.errorCode(t) != "confirmation_required" || !strings.Contains(withURL.stdout, "--browser") {
		t.Fatalf("with only --url: exit %d: %s", withURL.code, withURL.stdout)
	}
}

func TestUseSwitchesTheActiveProfileAndLogoutRemovesIt(t *testing.T) {
	fake, h := newInstance(t), newHarness(t)
	_ = h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin", "--profile", "prod")
	_ = h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin", "--profile", "staging")
	if h.config(t).Current != "staging" {
		t.Fatalf("current = %s", h.config(t).Current)
	}
	if result := h.run(t, terminals{}, "", "auth", "use", "prod"); result.code != 0 || h.config(t).Current != "prod" {
		t.Fatalf("use: exit %d %s", result.code, result.stdout)
	}
	if result := h.run(t, terminals{}, "", "auth", "use", "nope"); result.code != 2 || result.errorCode(t) != "invalid_flag" {
		t.Fatalf("use of a missing profile: exit %d %s", result.code, result.stdout)
	}
	logout := h.run(t, terminals{}, "", "auth", "logout")
	if logout.code != 0 || h.config(t).Profiles["prod"] != nil || h.keyring.values["marquekey/prod"] != "" || !strings.Contains(logout.stdout, "api_key_still_valid") {
		t.Fatalf("logout: exit %d %s", logout.code, logout.stdout)
	}
	all := h.run(t, terminals{}, "", "auth", "logout", "--all")
	if all.code != 2 || all.errorCode(t) != "confirmation_required" {
		t.Fatalf("logout --all without a terminal: exit %d %s", all.code, all.stdout)
	}
	if result := h.run(t, terminals{}, "", "auth", "logout", "--all", "--yes"); result.code != 0 || len(h.config(t).Profiles) != 0 || len(h.keyring.values) != 0 {
		t.Fatalf("logout --all --yes: exit %d %s", result.code, result.stdout)
	}
}
