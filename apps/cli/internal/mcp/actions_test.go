package mcp

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

func noSecret(t *testing.T, envelope map[string]any) {
	t.Helper()
	data, _ := json.Marshal(envelope)
	if strings.Contains(string(data), secretKey) || strings.Contains(string(data), "licenseKey") {
		t.Fatalf("the key left through the MCP: %s", data)
	}
}

func TestCreateLicenseNeverReturnsTheKeyAndOffersToSendIt(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	_, done := callTool(t, session, "create_license", map[string]any{"customer": customerID, "plan": planID, "term": "perpetual", "maxActivations": 3})
	noSecret(t, done)
	call := d.last("POST", "/v1/licenses")
	if done["ok"] != true || call.body["planId"] != planID || call.body["term"] != "perpetual" || dig(call.body, "overrides", "maxActivations") != float64(3) || call.header.Get("Idempotency-Key") == "" {
		t.Fatalf("done = %v, call = %+v", done, call)
	}
	next := dig(done, "result", "next").([]any)[0]
	if dig(next, "arguments", "operationId") != "licenses.sendKey" || dig(next, "arguments", "params", "id") != licenseID || dig(done, "result", "response", "license", "id") != licenseID {
		t.Fatalf("next = %v", next)
	}
	_, missing := callTool(t, session, "create_license", map[string]any{"customer": customerID})
	if dig(missing, "error", "code") != "invalid_arguments" || dig(dig(missing, "error", "issues").([]any)[0], "path") != "plan" {
		t.Fatalf("missing = %v", missing)
	}
}

func TestATrialIsCreatedForTheProductOfTheContextWithoutPlan(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "create_license", map[string]any{"customer": customerID, "term": "trial", "product": "acme"})
	if dig(preview, "result", "request", "path") != "/v1/trials" || dig(preview, "result", "request", "body", "productId") != productID {
		t.Fatalf("preview = %v", preview)
	}
	_, done := callTool(t, session, "create_license", map[string]any{"confirmationId": dig(preview, "result", "confirmationId")})
	noSecret(t, done)
	if done["ok"] != true || d.count("POST", "/v1/trials") != 1 || dig(done, "result", "response", "trialEndsAt") == nil {
		t.Fatalf("done = %v", done)
	}
}

func TestRotateLicenseKeyDropsTheNewKey(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	_, done := callTool(t, session, "rotate_license_key", map[string]any{"license": licenseID})
	noSecret(t, done)
	if done["ok"] != true || d.count("POST", "/v1/licenses/"+licenseID+"/rotate-key") != 1 {
		t.Fatalf("done = %v", done)
	}
}

func TestSuspendResumeAndDeactivateRunTheirRoutes(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	_, resumed := callTool(t, session, "resume_license", map[string]any{"license": licenseID})
	if dig(resumed, "result", "response", "status") != "active" || d.count("POST", "/v1/licenses/"+licenseID+"/resume") != 1 {
		t.Fatalf("resumed = %v", resumed)
	}
	_, deactivated := callTool(t, session, "deactivate_activation", map[string]any{"activation": "act_01J0000000000000000000000A"})
	if dig(deactivated, "result", "response", "status") != "deactivated" || d.count("POST", "/v1/activations/act_01J0000000000000000000000A/deactivate") != 1 {
		t.Fatalf("deactivated = %v", deactivated)
	}
	_, bad := callTool(t, session, "deactivate_activation", map[string]any{"activation": "../x"})
	if dig(bad, "error", "code") != "invalid_arguments" {
		t.Fatalf("bad = %v", bad)
	}
}

func TestCuratedReadsAnswerFromTheirRoutes(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectClient(t, server, nil)
	_, products := callTool(t, session, "list_products", nil)
	if len(dig(products, "result", "products").([]any)) != 1 {
		t.Fatalf("products = %v", products)
	}
	_, catalog := callTool(t, session, "get_catalog", map[string]any{"product": "acme"})
	if dig(catalog, "result", "catalog", "product") != "acme" || len(dig(catalog, "result", "plans").([]any)) != 1 {
		t.Fatalf("catalog = %v", catalog)
	}
	_, noProduct := callTool(t, session, "get_catalog", nil)
	if dig(noProduct, "error", "code") != "invalid_arguments" {
		t.Fatalf("noProduct = %v", noProduct)
	}
	_, customers := callTool(t, session, "search_customers", map[string]any{"query": "init", "limit": 500})
	if d.last("GET", "/v1/customers").query["q"][0] != "init" || d.last("GET", "/v1/customers").query["limit"][0] != "100" || dig(customers, "warnings").([]any)[0].(map[string]any)["code"] != "limit_clamped" {
		t.Fatalf("customers = %v", customers)
	}
	_, customer := callTool(t, session, "get_customer", map[string]any{"customer": customerID})
	if dig(customer, "result", "customer", "name", UntrustedKey) != "Initech" || len(dig(customer, "result", "licenses").([]any)) != 1 {
		t.Fatalf("customer = %v", customer)
	}
	_, license := callTool(t, session, "get_license", map[string]any{"license": licenseID})
	if dig(license, "result", "document", "claims", "sub") != licenseID || dig(license, "result", "license", "effective", "maxActivations") != float64(2) {
		t.Fatalf("license = %v", license)
	}
	_, activations := callTool(t, session, "list_activations", map[string]any{"license": licenseID, "status": "active"})
	if len(dig(activations, "result", "activations").([]any)) != 1 || dig(activations, "result", "active") != float64(1) || dig(activations, "result", "maxActivations") != float64(2) ||
		d.last("GET", "/v1/activations").query["licenseId"][0] != licenseID {
		t.Fatalf("activations = %v", activations)
	}
	_, usage := callTool(t, session, "get_usage", map[string]any{"license": licenseID})
	if dig(usage, "result", "maxUsageObserved", "seats") != float64(4) || len(dig(usage, "result", "reports").([]any)) != 1 {
		t.Fatalf("usage = %v", usage)
	}
	d.addEvent("license.suspended", "usr_1", map[string]any{"licenseId": licenseID})
	_, events := callTool(t, session, "list_events", map[string]any{"license": licenseID, "action": "license.*"})
	if len(dig(events, "result", "events").([]any)) != 1 || d.last("GET", "/v1/events").query["action"][0] != "license.*" {
		t.Fatalf("events = %v", events)
	}
	if d.writes() != 0 {
		t.Fatal("a read wrote")
	}
}

func TestListActivationsCountsEveryActivePageNotOnlyTheFirst(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.setLicense(map[string]any{"effective": map[string]any{"features": []string{"sso"}, "limits": map[string]any{"seats": 10}, "maxActivations": 250, "documentSeconds": 86400, "graceSeconds": 0}})
	const total = 230
	d.on("GET /v1/activations", func(call recorded) (int, any) {
		start := 0
		if cursor := call.query["cursor"]; len(cursor) > 0 {
			start, _ = strconv.Atoi(cursor[0])
		}
		limit, _ := strconv.Atoi(call.query["limit"][0])
		end := min(start+limit, total)
		page := []any{}
		for index := start; index < end; index++ {
			page = append(page, map[string]any{"id": "act_" + strconv.Itoa(index), "licenseId": licenseID, "status": "active", "hostname": nil, "lastSeenAt": "2026-10-29T10:00:00Z"})
		}
		next := any(nil)
		if end < total {
			next = strconv.Itoa(end)
		}
		return 200, map[string]any{"data": page, "nextCursor": next}
	})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	_, activations := callTool(t, session, "list_activations", map[string]any{"license": licenseID, "limit": 5})
	if dig(activations, "result", "active") != float64(total) || len(dig(activations, "result", "activations").([]any)) != 5 {
		t.Fatalf("activations = %v", activations)
	}
}
