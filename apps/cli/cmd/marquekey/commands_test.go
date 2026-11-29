package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"

	"marquekey.com/go/format"
)

type call struct {
	method string
	path   string
	query  url.Values
	header http.Header
	body   map[string]any
}

type apiFake struct {
	server  *httptest.Server
	mu      sync.Mutex
	calls   []call
	routes  map[string]func(call) (int, any)
	texts   map[string]string
	streams map[string]func(call) string
	hits    map[string]int
}

func newAPI(t *testing.T) *apiFake {
	t.Helper()
	fake := &apiFake{routes: map[string]func(call) (int, any){}, texts: map[string]string{}, streams: map[string]func(call) string{}, hits: map[string]int{}}
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		fake.mu.Lock()
		fake.hits[r.URL.Path]++
		fake.mu.Unlock()
		switch r.URL.Path {
		case "/v1/cli":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1", "install": nil})
			return
		case "/v1/credentials/current":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(credentialFor(token, "1.0.0"))
			return
		}
		entry := call{method: r.Method, path: r.URL.Path, query: r.URL.Query(), header: r.Header.Clone()}
		if data, _ := io.ReadAll(r.Body); len(data) > 0 {
			_ = json.Unmarshal(data, &entry.body)
		}
		fake.mu.Lock()
		fake.calls = append(fake.calls, entry)
		handler, found := fake.routes[r.Method+" "+r.URL.Path]
		text, isText := fake.texts[r.Method+" "+r.URL.Path]
		stream, isStream := fake.streams[r.Method+" "+r.URL.Path]
		fake.mu.Unlock()
		if isStream {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, stream(entry))
			return
		}
		if isText {
			w.Header().Set("Content-Type", "text/plain")
			_, _ = io.WriteString(w, text)
			return
		}
		if !found {
			problem(w, http.StatusNotFound, "not_found")
			return
		}
		status, body := handler(entry)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	}))
	t.Cleanup(fake.server.Close)
	t.Cleanup(func() { fake.assertOperationsExist(t) })
	return fake
}

func (f *apiFake) on(route string, status int, body any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.routes[route] = func(call) (int, any) { return status, body }
}

func (f *apiFake) requestsTo(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.hits[path]
}

func (f *apiFake) find(method string, path string) []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	found := []call{}
	for _, entry := range f.calls {
		if entry.method == method && entry.path == path {
			found = append(found, entry)
		}
	}
	return found
}

func (f *apiFake) assertOperationsExist(t *testing.T) {
	t.Helper()
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range f.calls {
		matched := false
		for _, operation := range document.Operations() {
			segments := strings.Split(operation.Path, "/")
			for index, segment := range segments {
				if strings.HasPrefix(segment, "{") {
					segments[index] = "[^/]+"
					continue
				}
				segments[index] = regexp.QuoteMeta(segment)
			}
			pattern := "^" + strings.Join(segments, "/") + "$"
			if operation.Method == entry.method && regexp.MustCompile(pattern).MatchString(entry.path) {
				matched = true
			}
		}
		if !matched {
			t.Errorf("%s %s is not an operation of the OpenAPI document", entry.method, entry.path)
		}
	}
}

func (h *harness) signIn(t *testing.T, fake *apiFake, token string) {
	t.Helper()
	login := h.run(t, terminals{}, token, "auth", "login", "--url", fake.server.URL, "--token-stdin")
	if login.code != 0 {
		t.Fatalf("login: %s %s", login.stdout, login.stderr)
	}
}

func (r cliRun) result(t *testing.T) map[string]any {
	t.Helper()
	if r.code != 0 {
		t.Fatalf("exit %d: %s %s", r.code, r.stdout, r.stderr)
	}
	result, _ := r.document(t)["result"].(map[string]any)
	return result
}

func page(items ...any) map[string]any {
	return map[string]any{"data": items, "nextCursor": nil}
}

var acme = map[string]any{"id": "prod_01A", "slug": "acme", "name": "Acme", "saleMode": "sales_led", "srcUrl": nil, "defaultLocale": "en", "archivedAt": nil}

func TestProductsListGetCreateArchiveAndResolveASlug(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("GET /v1/products", 200, page(acme))
	fake.on("GET /v1/products/prod_01A", 200, acme)
	fake.on("POST /v1/products", 201, acme)
	fake.on("POST /v1/products/prod_01A/archive", 200, acme)
	list := h.run(t, terminals{}, "", "products", "list", "--archived")
	if data, _ := list.result(t)["data"].([]any); len(data) != 1 || fake.find("GET", "/v1/products")[0].query.Get("archived") != "true" {
		t.Fatalf("list: %s", list.stdout)
	}
	if got := h.run(t, terminals{}, "", "products", "get", "acme").result(t); got["id"] != "prod_01A" {
		t.Fatalf("get: %v", got)
	}
	h.run(t, terminals{}, "", "products", "create", "--slug", "acme", "--name", "Acme", "--sale-mode", "hybrid").result(t)
	if body := fake.find("POST", "/v1/products")[0].body; body["slug"] != "acme" || body["name"] != "Acme" || body["saleMode"] != "hybrid" {
		t.Fatalf("create body: %v", body)
	}
	if asked := h.run(t, terminals{}, "", "products", "archive", "acme"); asked.errorCode(t) != "confirmation_required" || len(fake.find("POST", "/v1/products/prod_01A/archive")) != 0 {
		t.Fatalf("archive without --yes: %s", asked.stdout)
	}
	h.run(t, terminals{}, "", "products", "archive", "acme", "--yes").result(t)
	missing := h.run(t, terminals{}, "", "products", "get", "ghost")
	if missing.code == 0 || missing.errorCode(t) != "invalid_flag" {
		t.Fatalf("missing product: %d %s", missing.code, missing.stdout)
	}
}

func TestCatalogExportWritesTheFileAndImportSendsItWithPrune(t *testing.T) {
	fake, h, dir := newAPI(t), newHarness(t), t.TempDir()
	h.signIn(t, fake, "mk_sk_test_good")
	catalog := map[string]any{"v": 1, "product": "acme", "features": []any{map[string]any{"code": "sso", "archived": false}}, "limits": []any{}}
	fake.on("GET /v1/products", 200, page(acme))
	fake.on("GET /v1/products/prod_01A/catalog", 200, catalog)
	fake.on("PUT /v1/products/prod_01A/catalog", 200, map[string]any{"features": map[string]any{"created": 1}})
	file := filepath.Join(dir, "catalog.json")
	if exported := h.run(t, terminals{}, "", "products", "catalog", "export", "--product", "acme", "--out", file); exported.code != 0 {
		t.Fatalf("export: %s", exported.stdout)
	}
	data, _ := os.ReadFile(file)
	if !strings.Contains(string(data), `"sso"`) {
		t.Fatalf("file: %s", data)
	}
	noProduct := h.run(t, terminals{}, "", "products", "catalog", "export")
	if noProduct.code != 2 {
		t.Fatalf("without product: %d %s", noProduct.code, noProduct.stdout)
	}
	unconfirmed := h.run(t, terminals{}, "", "products", "catalog", "import", file, "--product", "acme", "--prune")
	if unconfirmed.code == 0 || !strings.Contains(unconfirmed.stdout, "confirmation_required") || len(fake.find("PUT", "/v1/products/prod_01A/catalog")) != 0 {
		t.Fatalf("import without --yes: %d %s", unconfirmed.code, unconfirmed.stdout)
	}
	h.run(t, terminals{}, "", "products", "catalog", "import", file, "--product", "acme", "--prune", "--yes").result(t)
	put := fake.find("PUT", "/v1/products/prod_01A/catalog")[0]
	if put.query.Get("prune") != "true" || put.body["product"] != "acme" {
		t.Fatalf("import: %v %v", put.query, put.body)
	}
}

func TestPlansCreateUpdateArchiveAndCopyToLive(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	plan := map[string]any{"id": "plan_01A", "slug": "pro", "name": "Pro", "productId": "prod_01A"}
	fake.on("GET /v1/products", 200, page(acme))
	fake.on("GET /v1/plans", 200, page(plan))
	fake.on("GET /v1/plans/plan_01A", 200, plan)
	fake.on("POST /v1/plans", 201, plan)
	fake.on("PATCH /v1/plans/plan_01A", 200, plan)
	fake.on("POST /v1/plans/plan_01A/archive", 200, plan)
	fake.on("POST /v1/plans/plan_01A/copy-to-live", 201, plan)
	h.run(t, terminals{}, "", "plans", "list", "--product", "acme").result(t)
	if fake.find("GET", "/v1/plans")[0].query.Get("productId") != "prod_01A" {
		t.Fatal("the product slug was not resolved to its id")
	}
	h.run(t, terminals{}, "", "plans", "get", "plan_01A").result(t)
	h.run(t, terminals{}, "", "plans", "create", "--product", "acme", "--slug", "pro", "--name", "Pro", "--max-activations", "3", "--features", "sso,audit", "--limit", "seats=10").result(t)
	body := fake.find("POST", "/v1/plans")[0].body
	limits, _ := body["limits"].(map[string]any)
	features, _ := body["features"].([]any)
	if body["productId"] != "prod_01A" || body["slug"] != "pro" || body["maxActivations"] != float64(3) || len(features) != 2 || limits["seats"] != float64(10) {
		t.Fatalf("create body: %v", body)
	}
	h.run(t, terminals{}, "", "plans", "update", "plan_01A", "--name", "Pro Plus").result(t)
	if patch := fake.find("PATCH", "/v1/plans/plan_01A")[0].body; len(patch) != 1 || patch["name"] != "Pro Plus" {
		t.Fatalf("update body: %v", patch)
	}
	if empty := h.run(t, terminals{}, "", "plans", "update", "plan_01A"); empty.code != 2 {
		t.Fatalf("empty update: %d", empty.code)
	}
	if bad := h.run(t, terminals{}, "", "plans", "create", "--product", "acme", "--slug", "x", "--name", "X", "--limit", "seats"); bad.code != 2 {
		t.Fatalf("bad limit: %d %s", bad.code, bad.stdout)
	}
	h.run(t, terminals{}, "", "plans", "archive", "plan_01A").result(t)
}

func TestCustomersCreateWithContacts(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	customer := map[string]any{"id": "cus_01A", "name": "Globex", "externalRef": nil, "archivedAt": nil}
	fake.on("GET /v1/customers", 200, page(customer))
	fake.on("GET /v1/customers/cus_01A", 200, customer)
	fake.on("POST /v1/customers", 201, customer)
	h.run(t, terminals{}, "", "customers", "list", "--q", "glob", "--limit", "5").result(t)
	if query := fake.find("GET", "/v1/customers")[0].query; query.Get("q") != "glob" || query.Get("limit") != "5" {
		t.Fatalf("query: %v", query)
	}
	h.run(t, terminals{}, "", "customers", "get", "cus_01A").result(t)
	h.run(t, terminals{}, "", "customers", "create", "--name", "Globex", "--email", "ops@globex.test", "--email", "it@globex.test").result(t)
	contacts, _ := fake.find("POST", "/v1/customers")[0].body["contacts"].([]any)
	if len(contacts) != 2 {
		t.Fatalf("contacts: %v", contacts)
	}
}

func TestLicensesIssueChangeAndRotate(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	license := map[string]any{"id": "lic_01A", "status": "active", "productId": "prod_01A", "keyPrefix": "mk_lic_test_ab"}
	fake.on("GET /v1/licenses", 200, page(license))
	fake.on("GET /v1/licenses/lic_01A", 200, license)
	fake.on("POST /v1/licenses", 201, map[string]any{"license": license, "licenseKey": "mk_lic_test_secret"})
	fake.on("PATCH /v1/licenses/lic_01A", 200, license)
	fake.on("POST /v1/licenses/lic_01A/suspend", 200, license)
	fake.on("POST /v1/licenses/lic_01A/resume", 200, license)
	fake.on("POST /v1/licenses/lic_01A/revoke", 200, license)
	fake.on("POST /v1/licenses/lic_01A/rotate-key", 200, map[string]any{"license": license, "licenseKey": "mk_lic_test_new"})
	fake.on("POST /v1/licenses/lic_01A/send-key", 200, map[string]any{"license": license, "sentTo": []any{"ops@globex.test"}})
	h.run(t, terminals{}, "", "licenses", "list", "--status", "active", "--customer", "cus_01A", "--plan", "plan_01A").result(t)
	if query := fake.find("GET", "/v1/licenses")[0].query; query.Get("status") != "active" || query.Get("customerId") != "cus_01A" || query.Get("planId") != "plan_01A" {
		t.Fatalf("query: %v", query)
	}
	h.run(t, terminals{}, "", "licenses", "get", "lic_01A").result(t)
	created := h.run(t, terminals{}, "", "licenses", "create", "--plan", "plan_01A", "--customer", "cus_01A", "--term", "perpetual", "--send-key").result(t)
	if created["licenseKey"] != "mk_lic_test_secret" {
		t.Fatalf("created: %v", created)
	}
	if body := fake.find("POST", "/v1/licenses")[0].body; body["planId"] != "plan_01A" || body["term"] != "perpetual" || body["sendKey"] != true {
		t.Fatalf("create body: %v", body)
	}
	h.run(t, terminals{}, "", "licenses", "update", "lic_01A", "--plan", "plan_02B").result(t)
	for _, action := range []string{"suspend", "resume", "revoke", "send-key"} {
		h.run(t, terminals{}, "", "licenses", action, "lic_01A").result(t)
	}
	if rotated := h.run(t, terminals{}, "", "licenses", "rotate-key", "lic_01A").result(t); rotated["licenseKey"] != "mk_lic_test_new" {
		t.Fatalf("rotated: %v", rotated)
	}
	if nothing := h.run(t, terminals{}, "", "licenses", "update", "lic_01A"); nothing.code != 2 {
		t.Fatalf("empty update: %d", nothing.code)
	}
}

func seedKey(t *testing.T) *format.SeedKey {
	t.Helper()
	seed, _, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	key, err := format.ParseSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func signedBundle(t *testing.T, product string, now int64) (string, string) {
	t.Helper()
	rootKey, issuerKey, instanceKey := seedKey(t), seedKey(t), seedKey(t)
	rootPublic, issuerPublic, instancePublic := rootKey.PublicKeyBytes(), issuerKey.PublicKeyBytes(), instanceKey.PublicKeyBytes()
	instance, _ := format.Thumbprint(instancePublic)
	kid, _ := format.Thumbprint(rootPublic)
	jwk, _ := format.PublicKeyToJWK(issuerPublic)
	day := int64(86400)
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: kid, Sub: "iss_01AAAAAAAAAAAAAAAAAAAAAAAA", Aud: product, Mod: format.ModeTest, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: now, Nbf: now - day, Exp: now + 365*day, Grace: 30 * day, Cap: []string{format.CapabilityLicenseIssue},
		Features: []string{"*"}, Limits: map[string]int64{}, Mdl: 30 * day, Mac: 1000,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := format.SignLicense(format.LicenseClaims{
		Iss: "iss_01AAAAAAAAAAAAAAAAAAAAAAAA", Aud: product, Sub: "lic_01AAAAAAAAAAAAAAAAAAAAAAAA", Jti: "doc_01AAAAAAAAAAAAAAAAAAAAAAAA", Mod: format.ModeTest,
		Cnf: format.LicenseCnf{Jkt: instance}, Iat: now, Nbf: now, Exp: now + 7*day, Grace: day, Plan: "plan_01A", Cus: "cus_01A",
		Features: []string{"sso"}, Limits: map[string]int64{"seats": 10}, Term: &format.Term{Kind: format.TermSubscription, Interval: "P1M"}, Src: "https://licenses.example.com",
	}, issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: certificate, Leaf: leaf})
	if err != nil {
		t.Fatal(err)
	}
	root, _ := format.EncodePublicKey(format.ModeTest, rootPublic)
	return bundle, root
}

func TestLicensesDocumentVerifiesTheBundleLocallyAgainstTheRootOfTheProduct(t *testing.T) {
	fake, h, dir := newAPI(t), newHarness(t), t.TempDir()
	h.signIn(t, fake, "mk_sk_test_good")
	bundle, root := signedBundle(t, "prod_01A", time.Now().Unix())
	fake.on("GET /v1/licenses/lic_01A", 200, map[string]any{"id": "lic_01A", "productId": "prod_01A"})
	fake.on("GET /v1/products/prod_01A/public-keys", 200, map[string]any{"productId": "prod_01A", "test": map[string]any{"publicKey": root}, "live": nil})
	fake.texts["POST /v1/activations/act_01A/bundle"] = bundle + "\n"
	fake.on("GET /v1/licenses/lic_01A/document", 200, map[string]any{"claims": map[string]any{"plan": "plan_01A"}})
	verified := h.run(t, terminals{}, "", "licenses", "document", "lic_01A", "--activation", "act_01A").result(t)
	claims, _ := verified["claims"].(map[string]any)
	if verified["verified"] != true || verified["status"] != "valid" || claims["plan"] != "plan_01A" || claims["aud"] != "prod_01A" {
		t.Fatalf("verified: %v", verified)
	}
	file := filepath.Join(dir, "license.bundle")
	write(t, file, bundle)
	if fromFile := h.run(t, terminals{}, "", "licenses", "document", "lic_01A", "--bundle", file).result(t); fromFile["verified"] != true {
		t.Fatalf("from file: %v", fromFile)
	}
	_, otherRoot := signedBundle(t, "prod_01A", time.Now().Unix())
	wrong := h.run(t, terminals{}, "", "licenses", "document", "lic_01A", "--bundle", file, "--root", otherRoot)
	if wrong.code == 0 || wrong.errorCode(t) != "unknown_root" {
		t.Fatalf("wrong root: %d %s", wrong.code, wrong.stdout)
	}
	write(t, file, "mkb1~not-a-bundle")
	if broken := h.run(t, terminals{}, "", "licenses", "document", "lic_01A", "--bundle", file); broken.code == 0 {
		t.Fatalf("broken bundle accepted: %s", broken.stdout)
	}
	preview := h.run(t, terminals{}, "", "licenses", "document", "lic_01A").result(t)
	if preview["verified"] != false {
		t.Fatalf("preview: %v", preview)
	}
}

func TestOfflineActivationsUploadTheRequestAndSaveTheBundle(t *testing.T) {
	fake, h, dir := newAPI(t), newHarness(t), t.TempDir()
	h.signIn(t, fake, "mk_sk_test_good")
	bundle := map[string]any{"activationId": "act_01A", "bundle": "mkb1~abc", "renewAfter": "2026-11-30T00:00:00Z"}
	fake.on("POST /v1/licenses/lic_01A/offline-activations", 201, bundle)
	fake.on("POST /v1/activations/act_01A/offline-refresh", 200, bundle)
	fake.on("POST /v1/activations/act_01A/offline-deactivations", 200, map[string]any{"id": "act_01A", "status": "deactivated"})
	fake.on("POST /v1/activations/act_01A/deactivate", 200, map[string]any{"id": "act_01A", "status": "deactivated"})
	request, out := filepath.Join(dir, "request.txt"), filepath.Join(dir, "bundle.txt")
	write(t, request, "eyJhbGciOi.e30.c2ln\n")
	done := h.run(t, terminals{}, "", "activations", "offline", "activate", "lic_01A", "--request", request, "--out", out).result(t)
	data, _ := os.ReadFile(out)
	info, _ := os.Stat(out)
	if done["activationId"] != "act_01A" || strings.TrimSpace(string(data)) != "mkb1~abc" || info.Mode().Perm() != 0o600 {
		t.Fatalf("activate: %v %q", done, data)
	}
	if body := fake.find("POST", "/v1/licenses/lic_01A/offline-activations")[0].body; body["request"] != "eyJhbGciOi.e30.c2ln" {
		t.Fatalf("request body: %v", body)
	}
	h.run(t, terminals{}, "", "activations", "offline", "refresh", "act_01A", "--request", request, "--out", out).result(t)
	h.run(t, terminals{}, "", "activations", "offline", "deactivate", "act_01A", "--request", request).result(t)
	h.run(t, terminals{}, "", "activations", "deactivate", "act_01A").result(t)
	if noOut := h.run(t, terminals{}, "", "activations", "offline", "activate", "lic_01A", "--request", request); noOut.code != 2 {
		t.Fatalf("without --out: %d", noOut.code)
	}
	if noFile := h.run(t, terminals{}, "", "activations", "offline", "activate", "lic_01A", "--request", filepath.Join(dir, "none"), "--out", out); noFile.code != 2 {
		t.Fatalf("missing request file: %d", noFile.code)
	}
}

func TestEventsListFiltersAndTailPrintsOnlyNewEventsOnce(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	first := map[string]any{"id": "evt_1", "at": "2999-01-01T00:00:01.000Z", "action": "license.suspended"}
	second := map[string]any{"id": "evt_2", "at": "2999-01-01T00:00:02.000Z", "action": "activation.created"}
	fake.on("GET /v1/events", 200, page(first))
	h.run(t, terminals{}, "", "events", "list", "--action", "license.*", "--license-id", "lic_01A", "--from", "2026-01-01T00:00:00Z").result(t)
	if query := fake.find("GET", "/v1/events")[0].query; query.Get("action") != "license.*" || query.Get("licenseId") != "lic_01A" || query.Get("from") != "2026-01-01T00:00:00Z" {
		t.Fatalf("query: %v", query)
	}
	polls := 0
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	fake.mu.Lock()
	fake.routes["GET /v1/events"] = func(call) (int, any) {
		polls++
		switch polls {
		case 1:
			return 200, page(first)
		case 2:
			return 200, page(second, first)
		}
		cancel()
		return 200, page(second, first)
	}
	fake.mu.Unlock()
	stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
	code := run(ctx, []string{"marquekey", "events", "tail", "--interval", "10ms"}, func(name string) string { return h.env[name] }, strings.NewReader(""), stdout, stderr, terminals{stdinFd: -1})
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, stdout, stderr)
	}
	lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
	ids := []string{}
	for _, line := range lines {
		var entry struct {
			Type  string `json:"type"`
			Event string `json:"event"`
			ID    string `json:"id"`
		}
		_ = json.Unmarshal([]byte(line), &entry)
		if entry.Type == "event" {
			ids = append(ids, entry.ID+":"+entry.Event)
		}
	}
	if strings.Join(ids, ",") != "evt_1:license.suspended,evt_2:activation.created" {
		t.Fatalf("events: %v\n%s", ids, stdout)
	}
	if !strings.Contains(lines[len(lines)-1], `"type":"result"`) {
		t.Fatalf("last line: %s", lines[len(lines)-1])
	}
}

func TestLogsListAndTail(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	entry := map[string]any{"id": "log_1", "at": "2999-01-01T00:00:01.000Z", "method": "POST", "route": "/v1/instance/activate", "status": 409, "code": "instance_limit_reached"}
	fake.on("GET /v1/dev/request-logs", 200, page(entry))
	h.run(t, terminals{}, "", "logs", "--status-class", "4xx", "--license-id", "lic_01A").result(t)
	if query := fake.find("GET", "/v1/dev/request-logs")[0].query; query.Get("statusClass") != "4xx" || query.Get("licenseId") != "lic_01A" {
		t.Fatalf("query: %v", query)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	logPolls := 0
	fake.mu.Lock()
	fake.routes["GET /v1/dev/request-logs"] = func(call) (int, any) {
		if logPolls++; logPolls > 1 {
			cancel()
		}
		return 200, page(entry)
	}
	fake.mu.Unlock()
	stdout := &bytes.Buffer{}
	code := run(ctx, []string{"marquekey", "logs", "--tail", "--interval", "10ms"}, func(name string) string { return h.env[name] }, strings.NewReader(""), stdout, &bytes.Buffer{}, terminals{stdinFd: -1})
	if code != 0 || !strings.Contains(stdout.String(), `"event":"/v1/instance/activate"`) {
		t.Fatalf("exit %d: %s", code, stdout)
	}
}

func TestWritesInLiveModeAskForTheSlugOfTheProduct(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_live_good")
	license := map[string]any{"id": "lic_01A", "status": "suspended"}
	fake.on("POST /v1/licenses/lic_01A/suspend", 200, license)
	fake.on("GET /v1/licenses", 200, page(license))
	if list := h.run(t, terminals{}, "", "licenses", "list"); list.code != 0 {
		t.Fatalf("reading in live mode asks nothing: %d %s", list.code, list.stdout)
	}
	writes := func() int { return len(fake.find("POST", "/v1/licenses/lic_01A/suspend")) }
	noTerminal := h.run(t, terminals{}, "", "licenses", "suspend", "lic_01A", "--product", "acme")
	if noTerminal.code != 2 || noTerminal.errorCode(t) != "confirmation_required" || writes() != 0 {
		t.Fatalf("no terminal: %d %s", noTerminal.code, noTerminal.stdout)
	}
	fake.on("GET /v1/products", 200, page(acme))
	wrong := h.run(t, interactive, "nope\n", "licenses", "suspend", "lic_01A", "--product", "acme")
	if wrong.code != 1 || !strings.Contains(wrong.stderr, "Type acme") || writes() != 0 {
		t.Fatalf("wrong slug: %d %s", wrong.code, wrong.stderr)
	}
	if right := h.run(t, interactive, "acme\n", "licenses", "suspend", "lic_01A", "--product", "acme"); right.code != 0 || writes() != 1 {
		t.Fatalf("right slug: %d %s", right.code, right.stderr)
	}
	if yes := h.run(t, terminals{}, "", "licenses", "suspend", "lic_01A", "--product", "acme", "--yes"); yes.code != 0 || writes() != 2 {
		t.Fatalf("--yes: %d %s", yes.code, yes.stdout)
	}
	vendorSlug := h.run(t, interactive, "example\n", "licenses", "suspend", "lic_01A")
	if vendorSlug.code != 0 || writes() != 3 {
		t.Fatalf("without a product the vendor slug is asked: %d %s", vendorSlug.code, vendorSlug.stderr)
	}
}

func TestGeneratedWritesInLiveModeAskForTheSlugToo(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_live_good")
	fake.on("POST /v1/licenses/lic_01A/suspend", 200, map[string]any{"id": "lic_01A", "status": "suspended"})
	writes := func() int { return len(fake.find("POST", "/v1/licenses/lic_01A/suspend")) }
	noTerminal := h.run(t, terminals{}, "", "api", "licenses", "suspend", "lic_01A", "--product", "acme")
	if noTerminal.code != 2 || noTerminal.errorCode(t) != "confirmation_required" || writes() != 0 {
		t.Fatalf("no terminal: %d %s", noTerminal.code, noTerminal.stdout)
	}
	if right := h.run(t, interactive, "acme\n", "api", "licenses", "suspend", "lic_01A", "--product", "acme"); right.code != 0 || writes() != 1 {
		t.Fatalf("right slug: %d %s", right.code, right.stderr)
	}
	if yes := h.run(t, terminals{}, "", "api", "licenses", "suspend", "lic_01A", "--product", "acme", "--yes"); yes.code != 0 || writes() != 2 {
		t.Fatalf("--yes: %d %s", yes.code, yes.stdout)
	}
}

func TestWritesInTestModeAskNothingAndCopyToLiveAlwaysAsks(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	plan := map[string]any{"id": "plan_01A"}
	fake.on("POST /v1/licenses/lic_01A/suspend", 200, map[string]any{"id": "lic_01A"})
	fake.on("POST /v1/plans/plan_01A/copy-to-live", 201, plan)
	if suspended := h.run(t, terminals{}, "", "licenses", "suspend", "lic_01A"); suspended.code != 0 {
		t.Fatalf("test mode: %d %s", suspended.code, suspended.stdout)
	}
	copied := h.run(t, terminals{}, "", "plans", "copy-to-live", "plan_01A")
	if copied.code != 2 || copied.errorCode(t) != "confirmation_required" || len(fake.find("POST", "/v1/plans/plan_01A/copy-to-live")) != 0 {
		t.Fatalf("copy-to-live: %d %s", copied.code, copied.stdout)
	}
	if forced := h.run(t, terminals{}, "", "plans", "copy-to-live", "plan_01A", "--yes"); forced.code != 0 {
		t.Fatalf("copy-to-live --yes: %d %s", forced.code, forced.stdout)
	}
}

func writeProject(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		write(t, path, content)
	}
	t.Chdir(dir)
	return dir
}

const sdkPackage = `{"name":"app","dependencies":{"@marquekey/sdk":"^1.0.0"},"imports":{"#marquekey-dev":{"development":"./src/license.dev.ts","default":"./src/license.nodev.ts"}}}`

func doctorSteps(t *testing.T, r cliRun) map[string]map[string]any {
	t.Helper()
	document := r.document(t)
	var steps []any
	if result, ok := document["result"].(map[string]any); ok {
		steps, _ = result["steps"].([]any)
	} else {
		failure, _ := document["error"].(map[string]any)
		steps, _ = failure["issues"].([]any)
	}
	byName := map[string]map[string]any{}
	for _, item := range steps {
		step, _ := item.(map[string]any)
		byName[step["name"].(string)] = step
	}
	return byName
}

func TestDoctorPassesOnAProjectWiredThroughTheDevImport(t *testing.T) {
	h := newHarness(t)
	writeProject(t, map[string]string{
		"package.json": sdkPackage,
		"node_modules/@marquekey/sdk/package.json": `{"version":"1.2.3"}`,
		"src/license.dev.ts":                       `export const devPublicKey = "mk_pub_dev_AAAA";`,
		"src/license.nodev.ts":                     `export const devPublicKey = undefined;`,
		"src/license.ts":                           `import { devPublicKey } from "#marquekey-dev";` + "\n" + `Marquekey.load({ publicKey: "mk_pub_test_BBBB", devPublicKey });`,
	})
	result := h.run(t, terminals{}, "", "doctor")
	steps := doctorSteps(t, result)
	if result.code != 0 || steps["SDK"]["result"] != "ok" || steps["Dev key"]["result"] != "ok" || steps["Mode key"]["result"] != "skipped" {
		t.Fatalf("doctor: %d %s", result.code, result.stdout)
	}
}

func TestDoctorFailsOnADevKeyOutsideLicenseDevOrReadFromTheEnvironment(t *testing.T) {
	cases := map[string]map[string]string{
		"literal in another file": {"src/license.ts": `Marquekey.load({ devPublicKey: "mk_pub_dev_AAAA" })`},
		"environment variable":    {"src/license.ts": `Marquekey.load({ devPublicKey: process.env.MARQUEKEY_DEV_PUBLIC_KEY })`},
		"bun environment":         {"src/license.ts": `const devPublicKey = Bun.env.DEV_ROOT_KEY`},
		"direct import":           {"src/license.ts": `import { devPublicKey } from "./license.dev.ts"`, "src/license.dev.ts": `export const devPublicKey = "mk_pub_dev_AAAA"`},
		"env file":                {".env.local": "MARQUEKEY_DEV_PUBLIC_KEY=mk_pub_dev_AAAA\n"},
		"go getenv":               {"license.go": `var devPublicKey = os.Getenv("DEV_PUBLIC_KEY")`},
		"go dev file untagged":    {"license_dev.go": "package main\n\nconst devPublicKey = \"mk_pub_dev_AAAA\"\n"},
		"missing imports field":   {"package.json": `{"dependencies":{"@marquekey/sdk":"^1.0.0"}}`, "src/license.dev.ts": `export const devPublicKey = "mk_pub_dev_AAAA"`},
	}
	for name, files := range cases {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			if _, ok := files["package.json"]; !ok {
				files["package.json"] = sdkPackage
			}
			writeProject(t, files)
			result := h.run(t, terminals{}, "", "doctor")
			steps := doctorSteps(t, result)
			if result.code == 0 || result.errorCode(t) != "dev_root_in_use" || steps["Dev key"]["result"] != "failed" {
				t.Fatalf("doctor: %d %s", result.code, result.stdout)
			}
		})
	}
}

func TestDoctorAllowsTheDevKeyInsideLicenseDevAndSkipsTestFiles(t *testing.T) {
	h := newHarness(t)
	writeProject(t, map[string]string{
		"package.json":        sdkPackage,
		"src/license.dev.ts":  `export const devPublicKey = "mk_pub_dev_AAAA";`,
		"src/license.test.ts": `expect(key).toBe("mk_pub_dev_AAAA")`,
		"node_modules/x/a.ts": `const k = "mk_pub_dev_AAAA"`,
		"license_dev.go":      "//go:build marquekeydev\n\npackage main\n\nconst devPublicKey = \"mk_pub_dev_AAAA\"\n",
	})
	if result := h.run(t, terminals{}, "", "doctor"); result.code != 0 {
		t.Fatalf("doctor: %d %s", result.code, result.stdout)
	}
}

func TestDoctorReportsAMissingSDKAndNoProject(t *testing.T) {
	h := newHarness(t)
	writeProject(t, map[string]string{"package.json": `{"name":"app"}`})
	result := h.run(t, terminals{}, "", "doctor")
	if result.code == 0 || doctorSteps(t, result)["SDK"]["result"] != "failed" {
		t.Fatalf("doctor: %d %s", result.code, result.stdout)
	}
	writeProject(t, map[string]string{"notes.txt": "nothing"})
	empty := h.run(t, terminals{}, "", "doctor")
	if empty.code != 2 || empty.errorCode(t) != "project_not_detected" {
		t.Fatalf("no project: %d %s", empty.code, empty.stdout)
	}
}

func TestDoctorChecksTheKeyOfTheModeCodegenAndTheServerWhenSignedIn(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	live := newAPI(t)
	live.on("GET /healthz", 200, map[string]any{"ok": true})
	product := map[string]any{"id": "prod_01A", "slug": "acme", "srcUrl": live.server.URL}
	catalog := map[string]any{"v": 1, "product": "acme", "features": []any{map[string]any{"code": "sso", "archived": false}}, "limits": []any{}, "metadataSchema": nil, "msv": nil}
	fake.on("GET /v1/products", 200, page(product))
	fake.on("GET /v1/products/prod_01A/public-keys", 200, map[string]any{"productId": "prod_01A", "test": map[string]any{"publicKey": "mk_pub_test_ROOT"}, "live": nil})
	fake.on("GET /v1/products/prod_01A/catalog", 200, catalog)
	dir := writeProject(t, map[string]string{
		"package.json":       sdkPackage,
		"src/license.ts":     `Marquekey.load({ publicKey: "mk_pub_test_ROOT" })`,
		"src/license.dev.ts": `export const devPublicKey = "mk_pub_dev_AAAA";`,
	})
	if made := h.run(t, terminals{}, "", "codegen", "--from", writeCatalog(t, catalog), "--out", filepath.Join(dir, "src", "marquekey.gen.ts")); made.code != 0 {
		t.Fatalf("codegen: %s", made.stdout)
	}
	good := h.run(t, terminals{}, "", "doctor", "--product", "acme")
	steps := doctorSteps(t, good)
	if good.code != 0 || steps["Mode key"]["result"] != "ok" || steps["Codegen"]["result"] != "ok" || steps["Src"]["result"] != "ok" {
		t.Fatalf("doctor: %d %s", good.code, good.stdout)
	}
	catalog["features"] = append(catalog["features"].([]any), map[string]any{"code": "audit", "archived": false})
	fake.on("GET /v1/products/prod_01A/catalog", 200, catalog)
	old := h.run(t, terminals{}, "", "doctor", "--product", "acme")
	if old.code != 12 || old.errorCode(t) != "catalog_drift" || doctorSteps(t, old)["Codegen"]["result"] != "failed" {
		t.Fatalf("old codegen: %d %s", old.code, old.stdout)
	}
	write(t, filepath.Join(dir, "src", "license.ts"), `Marquekey.load({ publicKey: "mk_pub_test_OTHER" })`)
	fake.on("GET /v1/products/prod_01A/catalog", 200, map[string]any{"v": 1, "product": "acme", "features": []any{map[string]any{"code": "sso", "archived": false}}, "limits": []any{}, "metadataSchema": nil, "msv": nil})
	mismatch := h.run(t, terminals{}, "", "doctor", "--product", "acme")
	if mismatch.code == 0 || mismatch.errorCode(t) != "mode_mismatch" {
		t.Fatalf("other key: %d %s", mismatch.code, mismatch.stdout)
	}
	live.server.Close()
	unreachable := h.run(t, terminals{}, "", "doctor", "--product", "acme")
	if doctorSteps(t, unreachable)["Src"]["result"] != "failed" {
		t.Fatalf("src down: %d %s", unreachable.code, unreachable.stdout)
	}
}

func writeCatalog(t *testing.T, catalog map[string]any) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "catalog.json")
	data, _ := json.Marshal(catalog)
	write(t, path, string(data))
	return path
}
