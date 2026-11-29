package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
)

type sessionServer struct {
	server       *httptest.Server
	reauthed     atomic.Bool
	password     atomic.Value
	credentialGE atomic.Int32
	revokes      atomic.Int32
}

func newSessionServer(t *testing.T, required bool) *sessionServer {
	t.Helper()
	fake := &sessionServer{}
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		reply := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		switch r.URL.Path {
		case "/v1/cli":
			reply(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1", "install": nil})
		case "/v1/credentials/current":
			fake.credentialGE.Add(1)
			session := map[string]any{"id": "ses_1", "authMethod": "password", "emailLogin": true, "reauthenticatedAt": nil}
			if fake.reauthed.Load() {
				session["reauthenticatedAt"] = time.Now().UTC().Format(time.RFC3339)
			}
			reply(map[string]any{
				"kind": "cli_session", "serverVersion": "1.0.0", "role": "owner", "mode": "test", "modeMax": "test",
				"user": map[string]string{"email": "ana@example.com"}, "vendor": map[string]string{"slug": "example"}, "session": session,
			})
		case "/v1/sessions/reauthenticate":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			fake.password.Store(body["password"])
			fake.reauthed.Store(true)
			reply(map[string]any{"reauthenticatedAt": time.Now().UTC().Format(time.RFC3339)})
		case "/v1/licenses/lic_01A/revoke":
			fake.revokes.Add(1)
			if required && !fake.reauthed.Load() {
				problem(w, http.StatusForbidden, "reauth_required")
				return
			}
			reply(map[string]any{"id": "lic_01A", "status": "revoked"})
		default:
			problem(w, http.StatusNotFound, "not_found")
		}
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

func (h *harness) sessionEnv(fake *sessionServer) {
	h.env["MARQUEKEY_URL"] = fake.server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_cs_session"
}

func TestAuthReauthConfirmsTheSessionWithThePasswordAndRevokeThenPasses(t *testing.T) {
	fake, h := newSessionServer(t, true), newHarness(t)
	h.sessionEnv(fake)
	denied := h.run(t, terminals{}, "", "licenses", "revoke", "lic_01A", "--yes")
	next, _ := denied.document(t)["error"].(map[string]any)["next"].([]any)
	if denied.errorCode(t) != "reauth_required" || len(next) != 1 || !strings.Contains(next[0].(map[string]any)["command"].(string), "auth reauth") {
		t.Fatalf("denied: %d %s", denied.code, denied.stdout)
	}
	reauth := h.run(t, interactive, "s3cret\n", "auth", "reauth", "--json=false")
	if reauth.code != 0 || fake.password.Load() != "s3cret" {
		t.Fatalf("reauth: %d %s %s", reauth.code, reauth.stdout, reauth.stderr)
	}
	if passed := h.run(t, terminals{}, "", "licenses", "revoke", "lic_01A", "--yes"); passed.code != 0 {
		t.Fatalf("revoke after reauth: %d %s", passed.code, passed.stdout)
	}
}

type browserReauthServer struct {
	server    *httptest.Server
	requests  atomic.Int32
	polls     atomic.Int32
	confirmAt int32
	pending   atomic.Bool
	reauthed  atomic.Bool
	password  atomic.Bool
}

func newBrowserReauthServer(t *testing.T, confirmAt int32) *browserReauthServer {
	t.Helper()
	fake := &browserReauthServer{confirmAt: confirmAt}
	fake.pending.Store(true)
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		reply := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		switch r.URL.Path {
		case "/v1/cli":
			reply(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1", "install": nil})
		case "/v1/credentials/current":
			polls := fake.polls.Add(1)
			if fake.confirmAt > 0 && polls > fake.confirmAt {
				fake.reauthed.Store(true)
				fake.pending.Store(false)
			}
			if fake.confirmAt < 0 && polls > -fake.confirmAt {
				fake.pending.Store(false)
			}
			session := map[string]any{"id": "ses_1", "authMethod": "github", "emailLogin": false, "pendingReauth": fake.pending.Load(), "reauthenticatedAt": nil}
			if fake.reauthed.Load() {
				session["reauthenticatedAt"] = time.Now().UTC().Format(time.RFC3339)
			}
			reply(map[string]any{
				"kind": "cli_session", "serverVersion": "1.0.0", "role": "owner", "mode": "test", "modeMax": "test",
				"user": map[string]string{"email": "ana@example.com"}, "vendor": map[string]string{"slug": "example"}, "session": session,
			})
		case "/v1/credentials/current/reauth-requests":
			fake.requests.Add(1)
			w.WriteHeader(http.StatusCreated)
			reply(map[string]any{"id": "clg_01A", "confirmationUrl": fake.server.URL + "/dashboard/cli-reauth/clg_01A", "expiresAt": "2030-01-01T00:00:00Z", "intervalSeconds": 1})
		case "/v1/sessions/reauthenticate":
			fake.password.Store(true)
			reply(map[string]any{"reauthenticatedAt": time.Now().UTC().Format(time.RFC3339)})
		default:
			problem(w, http.StatusNotFound, "not_found")
		}
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

func (h *harness) browserReauthEnv(fake *browserReauthServer) {
	h.env["MARQUEKEY_URL"] = fake.server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_cs_session"
}

func TestAuthReauthWithoutAPasswordWaitsForTheConfirmationInTheBrowser(t *testing.T) {
	fake, h := newBrowserReauthServer(t, 2), newHarness(t)
	h.browserReauthEnv(fake)
	run := h.run(t, terminals{}, "", "auth", "reauth", "--json=false")
	if run.code != 0 || fake.requests.Load() != 1 || fake.password.Load() {
		t.Fatalf("reauth: %d requests %d %s %s", run.code, fake.requests.Load(), run.stdout, run.stderr)
	}
	if !strings.Contains(run.stderr, fake.server.URL+"/dashboard/cli-reauth/clg_01A") {
		t.Fatalf("the confirmation page was not shown: %s", run.stderr)
	}
}

func TestAuthReauthFailsWhenTheBrowserConfirmationIsDenied(t *testing.T) {
	fake, h := newBrowserReauthServer(t, -2), newHarness(t)
	h.browserReauthEnv(fake)
	run := h.run(t, terminals{}, "", "auth", "reauth")
	if run.code == 0 || run.errorCode(t) != "reauth_required" || fake.requests.Load() != 1 {
		t.Fatalf("denied: %d %s", run.code, run.stdout)
	}
}

func TestAnInteractiveRevokeReauthenticatesAndRetries(t *testing.T) {
	fake, h := newSessionServer(t, true), newHarness(t)
	h.sessionEnv(fake)
	run := h.run(t, interactive, "s3cret\n", "licenses", "revoke", "lic_01A", "--yes", "--json=false")
	if run.code != 0 || fake.revokes.Load() != 2 || fake.password.Load() != "s3cret" {
		t.Fatalf("revoke: %d %s %s", run.code, run.stdout, run.stderr)
	}
}

func TestACuratedCommandExplainsAnUnauthenticatedErrorLikeTheGeneratedOne(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/licenses/lic_01A/revoke", 401, map[string]any{"code": "unauthenticated", "message": "no"})
	curated := h.run(t, terminals{}, "", "licenses", "revoke", "lic_01A", "--yes")
	generated := h.run(t, terminals{}, "", "api", "licenses", "revoke", "lic_01A", "--yes")
	curatedNext := curated.document(t)["error"].(map[string]any)["next"]
	generatedNext := generated.document(t)["error"].(map[string]any)["next"]
	if len(curatedNext.([]any)) == 0 || !jsonEqual(curatedNext, generatedNext) {
		t.Fatalf("curated %v generated %v", curatedNext, generatedNext)
	}
}

func jsonEqual(a any, b any) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}

func TestAnUnknownSubcommandUnderAGroupFailsWithUsageAndSuggestions(t *testing.T) {
	h := newHarness(t)
	run := h.run(t, terminals{}, "", "auth", "reauht", "--json")
	failure := run.document(t)["error"].(map[string]any)
	if run.code != 2 || failure["code"] != "invalid_flag" {
		t.Fatalf("exit %d: %s", run.code, run.stdout)
	}
	suggestions, _ := failure["suggestions"].([]any)
	if len(suggestions) == 0 || suggestions[0] != "reauth" {
		t.Fatalf("suggestions: %v", failure["suggestions"])
	}
	if bare := h.run(t, terminals{}, "", "auth", "--help"); bare.code != 0 {
		t.Fatalf("help: %d", bare.code)
	}
}

func TestGlobalFlagsBeforeApiStillRunTheGeneratedOperation(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("GET /v1/products", 200, page(map[string]any{"id": "prod_01A", "slug": "orbit"}))
	run := h.run(t, terminals{}, "", "--json", "--mode", "test", "api", "products", "list")
	if run.code != 0 || len(fake.find("GET", "/v1/products")) != 1 {
		t.Fatalf("exit %d: %s", run.code, run.stdout)
	}
}

func TestACuratedWriteWithATestKeyDoesNotAskTheServerForTheMode(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/licenses/lic_01A/suspend", 200, map[string]any{"id": "lic_01A", "status": "suspended"})
	before := fake.requestsTo("/v1/credentials/current")
	h.run(t, terminals{}, "", "licenses", "suspend", "lic_01A", "--yes").result(t)
	if after := fake.requestsTo("/v1/credentials/current"); after > before+1 {
		t.Fatalf("credential requests: %d to %d", before, after)
	}
}

func TestTheDebugLogHidesWebhookSecretsAndStoreKeys(t *testing.T) {
	text := api.Redact([]byte(`{"signingSecret":"mk_whsec_abcdef","secretAccessKey":"abc","keyPrefix":"mk_sk_test_ab","storeKey":"mk_store_xyz","label":"mk_store_other"}`))
	for _, leaked := range []string{"mk_whsec_abcdef", `"abc"`, "mk_store_xyz", "mk_store_other"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("leaked %s: %s", leaked, text)
		}
	}
	if !strings.Contains(text, `"keyPrefix":"mk_sk_`) {
		t.Fatalf("keyPrefix was hidden: %s", text)
	}
}

func TestACustomerNameWithTerminalEscapesIsPrintedWithoutThem(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("GET /v1/customers", 200, page(map[string]any{"id": "cus_01A", "name": "\x1b]52;c;ZXZpbA==\x07Globex", "externalRef": nil, "archivedAt": nil}))
	run := h.run(t, terminals{stdout: true}, "", "customers", "list", "--json=false")
	if run.code != 0 || strings.Contains(run.stdout, "\x1b") || !strings.Contains(run.stdout, "Globex") {
		t.Fatalf("exit %d: %q", run.code, run.stdout)
	}
}

func TestTheGeneratedCommandsPrintServerTextWithoutDELOrC1Controls(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("GET /v1/customers", 200, page(map[string]any{"id": "cus_01A", "name": "a\u009b2Jb\u007fGlobex", "externalRef": nil, "archivedAt": nil}))
	run := h.run(t, terminals{stdout: true}, "", "api", "customers", "list", "--json=false")
	if run.code != 0 || strings.ContainsAny(run.stdout, "\u009b\u007f") || !strings.Contains(run.stdout, "Globex") {
		t.Fatalf("exit %d: %q", run.code, run.stdout)
	}
}
