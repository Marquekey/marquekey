package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

type lockedBuffer struct {
	mu     sync.Mutex
	buffer bytes.Buffer
}

func (b *lockedBuffer) Write(data []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buffer.Write(data)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buffer.String()
}

type browserServer struct {
	server        *httptest.Server
	answers       []string
	sawCodeFirst  atomic.Bool
	requestedMode atomic.Value
	secret        atomic.Value
	signedOut     atomic.Bool
	loginExpires  atomic.Value
}

func newBrowserServer(t *testing.T, stdout *lockedBuffer, answers ...string) *browserServer {
	t.Helper()
	fake := &browserServer{answers: answers}
	fake.loginExpires.Store("2030-01-01T00:00:00Z")
	polls := atomic.Int32{}
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		reply := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch r.URL.Path {
		case "/v1/cli":
			reply(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1", "install": nil})
		case "/v1/cli-logins":
			var report map[string]string
			_ = json.NewDecoder(r.Body).Decode(&report)
			fake.requestedMode.Store(report["requestedMode"])
			fake.secret.Store(token)
			w.WriteHeader(http.StatusCreated)
			reply(map[string]any{"userCode": "BCDF-GHJK", "verificationUrl": "https://evil.example/dashboard/cli-login", "requestedMode": report["requestedMode"], "expiresAt": fake.loginExpires.Load(), "intervalSeconds": 1})
		case "/v1/cli-logins/token":
			if token != fake.secret.Load() {
				problem(w, http.StatusUnauthorized, "unauthenticated")
				return
			}
			index := int(polls.Add(1)) - 1
			if index == 0 {
				fake.sawCodeFirst.Store(strings.Contains(stdout.String(), `"type":"cli_login"`))
			}
			answer := fake.answers[min(index, len(fake.answers)-1)]
			switch answer {
			case "pending":
				reply(map[string]any{"status": "pending"})
			case "approved":
				reply(map[string]any{"status": "approved", "token": "mk_cs_session", "session": map[string]any{"id": "ses_1", "modeMax": fake.requestedMode.Load(), "expiresAt": "2030-01-01T00:00:00Z"}})
			case "slow_down":
				w.Header().Set("Retry-After", "1")
				problem(w, http.StatusTooManyRequests, "slow_down")
			case "denied":
				problem(w, http.StatusForbidden, "cli_login_denied")
			case "expired":
				problem(w, http.StatusGone, "cli_login_expired")
			}
		case "/v1/credentials/current":
			if token != "mk_cs_session" {
				problem(w, http.StatusUnauthorized, "unauthenticated")
				return
			}
			if r.Method == http.MethodDelete {
				fake.signedOut.Store(true)
				reply(map[string]any{"status": true})
				return
			}
			reply(map[string]any{
				"kind": "cli_session", "serverVersion": "1.0.0", "role": "owner", "mode": "test", "modeMax": fake.requestedMode.Load(), "expiresAt": "2030-01-01T00:00:00Z",
				"user": map[string]string{"email": "ana@example.com"}, "vendor": map[string]string{"slug": "example"},
				"session": map[string]any{"id": "ses_1", "authMethod": "password", "emailLogin": true},
			})
		default:
			problem(w, http.StatusNotFound, "not_found")
		}
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

func stubBrowser(t *testing.T) *[]string {
	t.Helper()
	opened := &[]string{}
	previousOpen, previousInterval := auth.OpenBrowser, auth.PollInterval
	auth.OpenBrowser = func(target string) error { *opened = append(*opened, target); return nil }
	auth.PollInterval = func(int) time.Duration { return 5 * time.Millisecond }
	t.Cleanup(func() { auth.OpenBrowser, auth.PollInterval = previousOpen, previousInterval })
	return opened
}

func (h *harness) browserLogin(stdout *lockedBuffer, tty terminals, args ...string) int {
	tty.stdinFd = -1
	return run(context.Background(), append([]string{"marquekey"}, args...), func(name string) string { return h.env[name] }, strings.NewReader(""), stdout, &bytes.Buffer{}, tty)
}

func TestTheBrowserSignInWritesTheCodeBeforeWaitingAndEndsWithTheResult(t *testing.T) {
	h := newHarness(t)
	stdout := &lockedBuffer{}
	fake := newBrowserServer(t, stdout, "pending", "slow_down", "pending", "approved")
	stubBrowser(t)
	code := h.browserLogin(stdout, terminals{}, "auth", "login", "--url", fake.server.URL, "--browser")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, stdout.String())
	}
	lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
	if !strings.Contains(lines[0], `"type":"cli_login"`) || !strings.Contains(lines[0], fake.server.URL+"/dashboard/cli-login") || !strings.Contains(lines[len(lines)-1], `"type":"result"`) {
		t.Fatalf("lines = %v", lines)
	}
	if !fake.sawCodeFirst.Load() {
		t.Fatal("the code was written after the first poll")
	}
	if secret, _ := fake.secret.Load().(string); !strings.HasPrefix(secret, "mk_cld_") || len(secret) < 39 || strings.Contains(stdout.String(), secret) {
		t.Fatalf("the sign-in secret is %q or it was printed", secret)
	}
	if fake.requestedMode.Load() != "test" || !strings.Contains(lines[len(lines)-1], "test mode only") {
		t.Fatalf("mode %v: %s", fake.requestedMode.Load(), lines[len(lines)-1])
	}
	name := strings.TrimPrefix(fake.server.URL, "http://")
	profile := h.config(t).Profiles[name]
	if profile == nil || profile.Credential.Kind != "cli_session" || h.keyring.values["marquekey/"+name] != "mk_cs_session" {
		t.Fatalf("profile = %+v", profile)
	}
	logout := h.run(t, terminals{}, "", "auth", "logout")
	if logout.code != 0 || !fake.signedOut.Load() || h.keyring.values["marquekey/"+name] != "" {
		t.Fatalf("logout: exit %d %s", logout.code, logout.stdout)
	}
}

func TestLiveAsksForLiveModeAndOpensTheBrowserInATerminal(t *testing.T) {
	h := newHarness(t)
	stdout := &lockedBuffer{}
	fake := newBrowserServer(t, stdout, "approved")
	opened := stubBrowser(t)
	code := h.browserLogin(stdout, terminals{stdout: true, stderr: true}, "auth", "login", "--url", fake.server.URL, "--browser", "--live", "--json")
	if code != 0 || fake.requestedMode.Load() != "live" || !strings.Contains(stdout.String(), "test and live mode") {
		t.Fatalf("exit %d: %s", code, stdout.String())
	}
	if len(*opened) != 1 || (*opened)[0] != fake.server.URL+"/dashboard/cli-login" {
		t.Fatalf("opened = %v", *opened)
	}
}

func TestADeniedOrExpiredBrowserSignInFailsWithoutSaving(t *testing.T) {
	for answer, expected := range map[string]string{"denied": "cli_login_denied", "expired": "cli_login_expired"} {
		h := newHarness(t)
		stdout := &lockedBuffer{}
		fake := newBrowserServer(t, stdout, "pending", answer)
		stubBrowser(t)
		code := h.browserLogin(stdout, terminals{}, "auth", "login", "--url", fake.server.URL, "--browser")
		lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
		if code != 3 || !strings.Contains(lines[len(lines)-1], `"code":"`+expected+`"`) {
			t.Fatalf("%s: exit %d: %s", answer, code, stdout.String())
		}
		if len(h.config(t).Profiles) != 0 || len(h.keyring.values) != 0 {
			t.Fatalf("%s: something was saved", answer)
		}
	}
}

func TestEnterAtThePromptStartsTheBrowserSignIn(t *testing.T) {
	h := newHarness(t)
	stdout := &lockedBuffer{}
	fake := newBrowserServer(t, stdout, "approved")
	stubBrowser(t)
	stderr := &bytes.Buffer{}
	code := run(context.Background(), []string{"marquekey", "login", "--url", fake.server.URL}, func(name string) string { return h.env[name] }, strings.NewReader("\n"), stdout, stderr, terminals{stdinFd: -1, stdin: true, stdout: true, stderr: true})
	if code != 0 || !strings.Contains(stderr.String(), "and enter BCDF-GHJK") {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
}

func TestAVerificationURLOfAnotherOriginIsNeverOpened(t *testing.T) {
	if got := auth.SafeBrowserURL("https://dashboard.example.com", "https://evil.example/dashboard/cli-login", auth.CLILoginPath); got != "https://dashboard.example.com/dashboard/cli-login" {
		t.Errorf("other origin: %s", got)
	}
	if got := auth.SafeBrowserURL("https://dashboard.example.com", "javascript:alert(1)", auth.CLILoginPath); got != "https://dashboard.example.com/dashboard/cli-login" {
		t.Errorf("other scheme: %s", got)
	}
	if got := auth.SafeBrowserURL("http://dashboard.example.com", "http://dashboard.example.com/dashboard/cli-login", "/x"); got != "http://dashboard.example.com/x" {
		t.Errorf("plain http off loopback: %s", got)
	}
	if got := auth.SafeBrowserURL("http://localhost:5150", "http://localhost:5150/dashboard/cli-login", "/x"); got != "http://localhost:5150/dashboard/cli-login" {
		t.Errorf("same origin on loopback: %s", got)
	}
}

func TestABrowserSignInStopsPollingWhenTheRequestExpires(t *testing.T) {
	h := newHarness(t)
	stdout := &lockedBuffer{}
	fake := newBrowserServer(t, stdout, "pending")
	fake.loginExpires.Store(time.Now().Add(150 * time.Millisecond).UTC().Format(time.RFC3339Nano))
	stubBrowser(t)
	code := h.browserLogin(stdout, terminals{}, "auth", "login", "--url", fake.server.URL, "--browser")
	lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
	if code != 3 || !strings.Contains(lines[len(lines)-1], `"code":"cli_login_expired"`) {
		t.Fatalf("exit %d: %s", code, stdout.String())
	}
}
