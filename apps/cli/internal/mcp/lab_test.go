package mcp

import (
	"context"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	testKey     = "mk_sk_test_good"
	liveKey     = "mk_sk_live_good"
	licenseID   = "lic_01J0000000000000000000000A"
	customerID  = "cus_01J0000000000000000000000A"
	planID      = "pln_01J0000000000000000000000A"
	productID   = "prod_01J0000000000000000000000A"
	secretKey   = "mk_lic_test_SECRETSECRETSECRET"
	instanceJkt = "jkt_instance_01"
)

type recorded struct {
	method string
	path   string
	query  map[string][]string
	mode   string
	header http.Header
	body   map[string]any
}

type devAPI struct {
	t         *testing.T
	server    *httptest.Server
	document  *api.Document
	mu        sync.Mutex
	calls     []recorded
	handlers  map[string]func(recorded) (int, any)
	expiresAt time.Time
	licenses  map[string]map[string]any
	usage     map[string]any
	events    []map[string]any
	logs      []map[string]any
}

func problem(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"code": code, "message": code, "status": status})
}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func (d *devAPI) operation(method string, path string) *api.Operation {
	for _, operation := range d.document.Operations() {
		segments := strings.Split(operation.Path, "/")
		for index, segment := range segments {
			if strings.HasPrefix(segment, "{") {
				segments[index] = "[^/]+"
				continue
			}
			segments[index] = regexp.QuoteMeta(segment)
		}
		if operation.Method == method && regexp.MustCompile("^"+strings.Join(segments, "/")+"$").MatchString(path) {
			return operation
		}
	}
	return nil
}

func license(status string) map[string]any {
	return map[string]any{
		"id": licenseID, "productId": productID, "customerId": customerID, "planId": planID, "status": status, "suspensionReason": nil,
		"term": "fixed", "contractEndsAt": nil, "revision": 1, "keyPrefix": "mk_lic_test_SEC", "metadata": nil,
		"effective": map[string]any{"features": []string{"sso"}, "limits": map[string]any{"seats": 10}, "maxActivations": 2, "documentSeconds": 86400, "graceSeconds": 0},
	}
}

func newDevAPI(t *testing.T) *devAPI {
	t.Helper()
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	d := &devAPI{t: t, document: document, handlers: map[string]func(recorded) (int, any){}, expiresAt: time.Now().Add(90 * 24 * time.Hour),
		licenses: map[string]map[string]any{licenseID: license("active")},
		usage: map[string]any{"from": "2026-10-01T00:00:00Z", "to": "2026-11-01T00:00:00Z", "current": map[string]any{"seats": 3}, "limits": map[string]any{"seats": 10},
			"overLimit": []any{}, "maxUsageObserved": map[string]any{"seats": 4}, "activations": []any{
				map[string]any{"activationId": "act_01J0000000000000000000000A", "status": "active", "reportedAt": "2026-10-29T10:00:00Z", "source": "heartbeat", "usage": map[string]any{"seats": 3}},
				map[string]any{"activationId": "act_01J0000000000000000000000B", "status": "deactivated", "reportedAt": nil, "source": nil, "usage": map[string]any{}},
			}},
		events: []map[string]any{},
		logs:   []map[string]any{},
	}
	d.routes()
	d.server = httptest.NewServer(http.HandlerFunc(d.serve))
	t.Cleanup(d.server.Close)
	return d
}

func (d *devAPI) credential(token string) map[string]any {
	mode := "test"
	if strings.HasPrefix(token, "mk_sk_live_") {
		mode = "live"
	}
	return map[string]any{
		"kind": "api_key", "serverVersion": "0.0.0-dev", "role": "developer", "mode": mode, "modeMax": nil, "expiresAt": d.expiresAt.UTC().Format(time.RFC3339),
		"user": map[string]string{"id": "usr_1", "name": "Ana", "email": "ana@example.com"}, "vendor": map[string]string{"id": "ven_1", "name": "Example", "slug": "example"},
		"keyDetail": map[string]any{"id": "key_1", "name": "agent", "keyPrefix": token[:min(len(token), 15)], "scopes": []string{}},
	}
}

func (d *devAPI) serve(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if r.URL.Path == "/v1/cli" {
		reply(w, 200, map[string]any{"api": "v1", "minimumCliVersion": "0.0.1", "install": nil})
		return
	}
	if token != testKey && token != liveKey {
		problem(w, 401, "credential_invalid")
		return
	}
	if r.URL.Path == "/v1/credentials/current" {
		reply(w, 200, d.credential(token))
		return
	}
	entry := recorded{method: r.Method, path: r.URL.Path, query: r.URL.Query(), mode: r.Header.Get(api.ModeHeader), header: r.Header.Clone()}
	if data, _ := io.ReadAll(r.Body); len(data) > 0 {
		_ = json.Unmarshal(data, &entry.body)
	}
	operation := d.operation(r.Method, r.URL.Path)
	if operation == nil {
		d.t.Errorf("%s %s is not an operation of the OpenAPI document", r.Method, r.URL.Path)
		problem(w, 404, "route_not_found")
		return
	}
	d.mu.Lock()
	d.calls = append(d.calls, entry)
	handler := d.handlers[r.Method+" "+r.URL.Path]
	d.mu.Unlock()
	if operation.DashboardOnly() {
		problem(w, 401, "panel_session_required")
		return
	}
	if handler == nil {
		problem(w, 404, "not_found")
		return
	}
	d.mu.Lock()
	status, body := handler(entry)
	data, _ := json.Marshal(body)
	d.mu.Unlock()
	if status >= 400 {
		if _, ok := body.(map[string]any); ok {
			w.Header().Set("Content-Type", "application/problem+json")
			w.WriteHeader(status)
			_, _ = w.Write(data)
			return
		}
		problem(w, status, body.(string))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func (d *devAPI) on(route string, handler func(recorded) (int, any)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.handlers[route] = handler
}

func (d *devAPI) setLicense(changes map[string]any) {
	d.mu.Lock()
	defer d.mu.Unlock()
	maps.Copy(d.licenses[licenseID], changes)
}

func (d *devAPI) addEvent(action string, actor string, data map[string]any) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.events = append([]map[string]any{{"id": "evt_" + action, "at": "2026-10-30T10:00:00Z", "mode": "test", "productId": productID, "actorType": "instance", "actorId": actor,
		"action": action, "licenseId": licenseID, "customerId": customerID, "requestId": "req_1", "data": data}}, d.events...)
}

func (d *devAPI) addLog(route string, status int, code string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.logs = append([]map[string]any{{"id": "rql_1", "at": "2026-10-30T10:00:00Z", "method": "POST", "route": route, "path": route, "status": status, "code": code,
		"durationMs": 12, "credentialKind": "instance", "credentialId": nil, "instanceJkt": instanceJkt, "productId": productID, "requestId": "req_1"}}, d.logs...)
}

func (d *devAPI) count(method string, path string) int {
	d.mu.Lock()
	defer d.mu.Unlock()
	found := 0
	for _, call := range d.calls {
		if call.method == method && call.path == path {
			found++
		}
	}
	return found
}

func (d *devAPI) last(method string, path string) recorded {
	d.mu.Lock()
	defer d.mu.Unlock()
	for index := len(d.calls) - 1; index >= 0; index-- {
		if d.calls[index].method == method && d.calls[index].path == path {
			return d.calls[index]
		}
	}
	return recorded{}
}

func (d *devAPI) writes() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	found := 0
	for _, call := range d.calls {
		if call.method != http.MethodGet {
			found++
		}
	}
	return found
}

func pageOf(items any) map[string]any {
	return map[string]any{"data": items, "nextCursor": nil}
}

func (d *devAPI) routes() {
	product := map[string]any{"id": productID, "slug": "acme", "name": "Acme", "saleMode": "sales_led"}
	d.handlers["GET /v1/products"] = func(recorded) (int, any) { return 200, pageOf([]any{product}) }
	d.handlers["GET /v1/products/"+productID+"/catalog"] = func(recorded) (int, any) {
		return 200, map[string]any{"v": 1, "product": "acme", "features": []any{map[string]any{"code": "sso"}}, "limits": []any{}}
	}
	d.handlers["GET /v1/plans"] = func(recorded) (int, any) { return 200, pageOf([]any{map[string]any{"id": planID, "slug": "pro"}}) }
	d.handlers["GET /v1/customers"] = func(recorded) (int, any) {
		return 200, pageOf([]any{map[string]any{"id": customerID, "name": "Initech"}})
	}
	d.handlers["GET /v1/customers/"+customerID] = func(recorded) (int, any) {
		return 200, map[string]any{"id": customerID, "name": "Initech", "contacts": []any{}}
	}
	d.handlers["GET /v1/licenses"] = func(recorded) (int, any) { return 200, pageOf([]any{d.licenses[licenseID]}) }
	d.handlers["GET /v1/licenses/"+licenseID] = func(recorded) (int, any) { return 200, d.licenses[licenseID] }
	d.handlers["GET /v1/licenses/"+licenseID+"/document"] = func(recorded) (int, any) {
		return 200, map[string]any{"claims": map[string]any{"sub": licenseID, "features": []string{"sso"}}, "src": "https://licenses.example.com", "lifeSeconds": map[string]any{"online": 86400, "offline": 0}, "termsDigest": "abc", "issuerActive": true, "clamped": []any{}}
	}
	d.handlers["GET /v1/usage/licenses/"+licenseID] = func(recorded) (int, any) { return 200, d.usage }
	d.handlers["GET /v1/activations"] = func(call recorded) (int, any) {
		found := []any{}
		for _, item := range []map[string]any{
			{"id": "act_01J0000000000000000000000A", "licenseId": licenseID, "status": "active", "hostname": "build-01", "lastSeenAt": "2026-10-29T10:00:00Z"},
			{"id": "act_01J0000000000000000000000B", "licenseId": licenseID, "status": "deactivated", "hostname": nil, "lastSeenAt": "2026-10-20T10:00:00Z"},
		} {
			if want := call.query["licenseId"]; len(want) > 0 && item["licenseId"] != want[0] {
				continue
			}
			if want := call.query["status"]; len(want) > 0 && item["status"] != want[0] {
				continue
			}
			found = append(found, item)
		}
		return 200, pageOf(found)
	}
	d.handlers["GET /v1/events"] = func(call recorded) (int, any) {
		found := []any{}
		for _, item := range d.events {
			if want := call.query["licenseId"]; len(want) > 0 && item["licenseId"] != want[0] {
				continue
			}
			if want := call.query["actorId"]; len(want) > 0 && item["actorId"] != want[0] {
				continue
			}
			if want := call.query["action"]; len(want) > 0 && !strings.HasPrefix(item["action"].(string), strings.TrimSuffix(want[0], "*")) {
				continue
			}
			found = append(found, item)
		}
		return 200, pageOf(found)
	}
	d.handlers["GET /v1/dev/request-logs"] = func(call recorded) (int, any) {
		if call.mode == "live" {
			return 403, "test_mode_only"
		}
		return 200, pageOf(d.logs)
	}
	secret := func(status string) map[string]any {
		return map[string]any{"license": license(status), "licenseKey": secretKey}
	}
	d.handlers["POST /v1/licenses"] = func(recorded) (int, any) { return 201, secret("active") }
	d.handlers["POST /v1/trials"] = func(recorded) (int, any) {
		return 201, map[string]any{"license": license("active"), "licenseKey": secretKey, "trialEndsAt": "2026-11-13T00:00:00Z"}
	}
	d.handlers["POST /v1/licenses/"+licenseID+"/rotate-key"] = func(recorded) (int, any) { return 200, secret("active") }
	d.handlers["POST /v1/licenses/"+licenseID+"/suspend"] = func(recorded) (int, any) {
		d.licenses[licenseID]["status"] = "suspended"
		return 200, d.licenses[licenseID]
	}
	d.handlers["POST /v1/licenses/"+licenseID+"/resume"] = func(recorded) (int, any) {
		d.licenses[licenseID]["status"] = "active"
		return 200, d.licenses[licenseID]
	}
	d.handlers["POST /v1/licenses/"+licenseID+"/revoke"] = func(recorded) (int, any) {
		d.licenses[licenseID]["status"] = "revoked"
		return 200, d.licenses[licenseID]
	}
	d.handlers["POST /v1/activations/act_01J0000000000000000000000A/deactivate"] = func(recorded) (int, any) {
		return 200, map[string]any{"id": "act_01J0000000000000000000000A", "licenseId": licenseID, "status": "deactivated"}
	}
}

type harness struct {
	home string
	env  map[string]string
	now  time.Time
	dir  string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	home := t.TempDir()
	return &harness{home: home, env: map[string]string{"HOME": home}, now: time.Now(), dir: t.TempDir()}
}

func (h *harness) signIn(d *devAPI, token string) *harness {
	h.env["MARQUEKEY_URL"] = d.server.URL
	h.env["MARQUEKEY_TOKEN"] = token
	return h
}

func (h *harness) app() *app.App {
	return &app.App{
		Name: "marquekey", Prefix: "MARQUEKEY_", Version: "0.0.0-dev",
		Stdin: strings.NewReader(""), Stdout: io.Discard, Stderr: io.Discard, StdinFd: -1,
		Getenv: func(name string) string { return h.env[name] },
		Now:    func() time.Time { return h.now },
		Out:    &output.Printer{Stdout: io.Discard, Stderr: io.Discard},
	}
}

func newTestServer(t *testing.T, h *harness, options Options) *Server {
	t.Helper()
	if options.Dir == "" {
		options.Dir = h.dir
	}
	server, err := NewServer(h.app(), options)
	if err != nil {
		t.Fatal(err)
	}
	return server
}

func connectVersion(t *testing.T, server *Server, version string, options *sdk.ClientOptions) *sdk.ClientSession {
	t.Helper()
	serverTransport, clientTransport := sdk.NewInMemoryTransports()
	if _, err := server.SDK().Connect(context.Background(), serverTransport, nil); err != nil {
		t.Fatal(err)
	}
	client := sdk.NewClient(&sdk.Implementation{Name: "claude-code", Version: "2.1.0"}, options)
	var sessionOptions *sdk.ClientSessionOptions
	if version != "" {
		sessionOptions = &sdk.ClientSessionOptions{ProtocolVersion: version}
	}
	session, err := client.Connect(context.Background(), clientTransport, sessionOptions)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func connectClient(t *testing.T, server *Server, options *sdk.ClientOptions) *sdk.ClientSession {
	t.Helper()
	return connectVersion(t, server, "", options)
}

func callTool(t *testing.T, session *sdk.ClientSession, name string, args map[string]any) (*sdk.CallToolResult, map[string]any) {
	t.Helper()
	result, err := session.CallTool(context.Background(), &sdk.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	structured, _ := result.StructuredContent.(map[string]any)
	text := result.Content[0].(*sdk.TextContent).Text
	var fromText map[string]any
	if err := json.Unmarshal([]byte(text), &fromText); err != nil {
		t.Fatalf("content is not the JSON of the envelope: %s", text)
	}
	again, _ := json.Marshal(fromText)
	direct, _ := json.Marshal(structured)
	if string(again) != string(direct) {
		t.Fatalf("content and structuredContent differ:\n%s\n%s", again, direct)
	}
	return result, structured
}

func accepting(typed string) *sdk.ClientOptions {
	return &sdk.ClientOptions{ElicitationHandler: func(ctx context.Context, req *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		content := map[string]any{"confirm": true}
		if typed != "" {
			content["typeToConfirm"] = typed
		}
		return &sdk.ElicitResult{Action: "accept", Content: content}, nil
	}}
}

func dig(value any, path ...string) any {
	for _, key := range path {
		object, ok := value.(map[string]any)
		if !ok {
			return nil
		}
		value = object[key]
	}
	return value
}
