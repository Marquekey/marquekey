package mcp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestAResponseOverTheLimitIsCutWithTruncatedOmittedAndTheCursor(t *testing.T) {
	items := []map[string]any{}
	for index := range 60 {
		items = append(items, map[string]any{"slug": "lic-" + strings.Repeat("x", 300), "index": index})
	}
	envelope := &Envelope{OK: true, Result: map[string]any{"licenses": items, "nextCursor": "c2"}, Warnings: []Warning{}}
	data := Fit(envelope, MaxResponseBytes)
	if len(data) > MaxResponseBytes {
		t.Fatalf("%d bytes", len(data))
	}
	var parsed map[string]any
	_ = json.Unmarshal(data, &parsed)
	result := parsed["result"].(map[string]any)
	kept := len(result["licenses"].([]any))
	if result["truncated"] != true || int(result["omitted"].(float64)) != 60-kept || result["nextCursor"] != "c2" || kept == 0 {
		t.Fatalf("result = %v", result["omitted"])
	}
	if parsed["warnings"].([]any)[0].(map[string]any)["code"] != "response_truncated" {
		t.Fatalf("warnings = %v", parsed["warnings"])
	}
	small := Fit(&Envelope{OK: true, Result: map[string]any{"a": 1}, Warnings: []Warning{}}, MaxResponseBytes)
	if strings.Contains(string(small), "truncated") {
		t.Fatalf("small = %s", small)
	}
}

func TestAListInsideTheResponseOfAnOperationIsCutAndNotDropped(t *testing.T) {
	items := []any{}
	for index := range 60 {
		items = append(items, map[string]any{"slug": "cus-" + strings.Repeat("x", 300), "index": index})
	}
	envelope := &Envelope{OK: true, Result: map[string]any{"response": map[string]any{"data": items, "nextCursor": "c2"}}, Warnings: []Warning{}}
	var parsed map[string]any
	_ = json.Unmarshal(Fit(envelope, MaxResponseBytes), &parsed)
	result := parsed["result"].(map[string]any)
	kept, _ := dig(result, "response", "data").([]any)
	warning := dig(parsed["warnings"].([]any)[0], "message").(string)
	if !strings.Contains(warning, "fields") || len(kept) == 0 || result["truncated"] != true || int(result["omitted"].(float64)) != 60-len(kept) || dig(result, "response", "nextCursor") != "c2" {
		t.Fatalf("result = %v", result)
	}
}

func TestNextHasThreeFormsAndTheTableOfTheMCPWinsOverTheCLI(t *testing.T) {
	next := NextContext{Name: "marquekey", Profile: "agent", Origin: "https://licenses.example.com"}
	missing := NextFor("credential_missing", next, []output.Next{{Command: "marquekey auth login --url x"}})
	if missing[0].Command != "marquekey auth login --profile agent" || missing[0].For != ForUser {
		t.Fatalf("credential_missing = %+v", missing)
	}
	if bare := NextFor("credential_missing", NextContext{Name: "marquekey"}, nil); bare[0].Command != "marquekey auth login" {
		t.Fatalf("without profile = %+v", bare)
	}
	if update := NextFor("incompatible_cli", next, nil); update[0].Command != "marquekey update" || !strings.Contains(update[0].Reason, "restart the MCP server") {
		t.Fatalf("incompatible = %+v", update)
	}
	if panel := NextFor("panel_session_required", next, nil); panel[0].URL != "https://licenses.example.com" || panel[0].For != ForUser || panel[0].Tool != "" {
		t.Fatalf("panel = %+v", panel)
	}
	if live := NextFor("live_writes_disabled", next, nil); live[0].Command != "marquekey mcp --allow-live" {
		t.Fatalf("live = %+v", live)
	}
	converted := NextFor("license_suspended", next, []output.Next{{Command: "marquekey licenses resume lic_1 --profile agent", Reason: "resume"}, {Step: "contact support", Reason: "contact support"}})
	if converted[0].Command != "marquekey licenses resume lic_1" || converted[0].For != ForUser || converted[1].Step != "contact support" || converted[1].Text != "contact support" {
		t.Fatalf("converted = %+v", converted)
	}
}

func TestTheCategoryOfACodeIsTheRowOfItsExitCode(t *testing.T) {
	cases := map[string]string{
		"local_error": CategoryInternal, "invalid_flag": CategoryUsage, "credential_missing": CategoryAuth, "missing_permission": CategoryPermission,
		"unreachable_dns": CategoryUnreachable, "incompatible_cli": CategoryIncompatible, "catalog_drift": CategoryFailed,
		"confirmation_expired": CategoryConflict, "server_restart_required": CategoryIncompatible, "live_writes_disabled": CategoryPermission,
		"panel_session_required": CategoryAuth,
	}
	for code, category := range cases {
		if got := CategoryOf(code, 0); got != category {
			t.Errorf("%s: %s, want %s", code, got, category)
		}
	}
	if CategoryOf("some_conflict", 409) != CategoryConflict || CategoryOf("server_error", 500) != CategoryInternal || CategoryOf("not_found", 404) != CategoryNotFound {
		t.Fatal("unknown codes take the category of their status")
	}
}

func TestOnlyTheLoginCommandCarriesTheProfile(t *testing.T) {
	if got := UserCommand("marquekey", "agent", "auth", "login"); got != "marquekey auth login --profile agent" {
		t.Fatal(got)
	}
	if got := UserCommand("marquekey", "agent", "licenses", "revoke", "lic_1"); got != "marquekey licenses revoke lic_1" {
		t.Fatal(got)
	}
}

func TestALimitOverItsMaximumIsClampedWithAWarning(t *testing.T) {
	warnings := []Warning{}
	if ClampLimit(5000, MaxListLimit, "limit", &warnings) != MaxListLimit || warnings[0].Code != "limit_clamped" {
		t.Fatalf("warnings = %+v", warnings)
	}
	if ClampLimit(10, MaxListLimit, "limit", &warnings) != 10 || len(warnings) != 1 {
		t.Fatal("a limit under the maximum stays")
	}
	if Clip(strings.Repeat("a", 600), MaxSummaryText) != strings.Repeat("a", MaxSummaryText-1)+"…" {
		t.Fatal("clip")
	}
}

func TestTheUserAgentNamesTheCLIAndTheClientCleanedAndCut(t *testing.T) {
	agent := UserAgent("marquekey", "0.4.2", &sdk.Implementation{Name: "claude\x01-code" + strings.Repeat("x", 100), Version: "2.1.0\n"})
	if !strings.HasPrefix(agent, "marquekey/0.4.2 (") || !strings.Contains(agent, ") mcp/claude-code") || strings.ContainsAny(agent, "\x01\n") {
		t.Fatal(agent)
	}
	client := agent[strings.Index(agent, "mcp/")+4 : strings.LastIndex(agent, "/")]
	if len([]rune(client)) > maxClientField {
		t.Fatalf("client = %d characters", len(client))
	}
	if UserAgent("marquekey", "1.0.0", nil) != "marquekey/1.0.0 ("+runtime.GOOS+"/"+runtime.GOARCH+") mcp/unknown/unknown" {
		t.Fatal(UserAgent("marquekey", "1.0.0", nil))
	}
}

func TestUnknownArgumentsAreAnErrorResultWithIssuesNotAProtocolError(t *testing.T) {
	session := connectClient(t, newTestServer(t, newHarness(t), Options{}), nil)
	result, envelope := callTool(t, session, "get_context", map[string]any{"verbose": true})
	if !result.IsError || dig(envelope, "error", "code") != "invalid_arguments" || dig(envelope, "error", "category") != CategoryUsage {
		t.Fatalf("envelope = %v", envelope)
	}
	if issues := dig(envelope, "error", "issues").([]any); dig(issues[0], "path") != "verbose" {
		t.Fatalf("issues = %v", issues)
	}
}

func TestWithoutACredentialTheServerStartsAndToolsAnswerCredentialMissing(t *testing.T) {
	h := newHarness(t)
	h.env["MARQUEKEY_PROFILE"] = "agent"
	session := connectClient(t, newTestServer(t, h, Options{}), accepting(""))
	tools, err := session.ListTools(context.Background(), nil)
	if err != nil || len(tools.Tools) == 0 {
		t.Fatalf("tools = %v, %v", tools, err)
	}
	result, envelope := callTool(t, session, "get_context", nil)
	if result.IsError || dig(envelope, "result", "credential", "error", "code") != "credential_missing" {
		t.Fatalf("envelope = %v", envelope)
	}
	next := dig(envelope, "result", "credential", "error", "next").([]any)
	if dig(next[0], "command") != "marquekey auth login --profile agent" || dig(next[0], "for") != ForUser {
		t.Fatalf("next = %v", next)
	}
	if dig(envelope, "result", "client", "name") != "claude-code" || dig(envelope, "result", "client", "elicitation", "form") != true {
		t.Fatalf("client = %v", dig(envelope, "result", "client"))
	}
	_, licenses := callTool(t, session, "search_licenses", nil)
	if dig(licenses, "error", "code") != "credential_missing" || dig(licenses, "error", "category") != CategoryAuth {
		t.Fatalf("licenses = %v", licenses)
	}
}

func TestALoginInAnotherTerminalCountsInTheNextCallWithoutRestarting(t *testing.T) {
	d, h := newDevAPI(t), newHarness(t)
	session := connectClient(t, newTestServer(t, h, Options{}), nil)
	_, before := callTool(t, session, "get_context", nil)
	if dig(before, "result", "credential", "error", "code") != "credential_missing" {
		t.Fatalf("before = %v", dig(before, "result", "credential"))
	}
	h.signIn(d, testKey)
	_, after := callTool(t, session, "get_context", nil)
	if dig(after, "result", "credential", "error") != nil || dig(after, "result", "credential", "apiKey") != "agent" || dig(after, "result", "credential", "mode") != "test" {
		t.Fatalf("after = %v", dig(after, "result"))
	}
	if dig(after, "result", "context", "mode") != "test" || dig(after, "result", "allowLive") != false || dig(after, "context", "instance") != d.server.URL {
		t.Fatalf("context = %v", after)
	}
}

func TestTheContextOfTheCLIFolderGivesTheProductAndTheMode(t *testing.T) {
	d, h := newDevAPI(t), newHarness(t)
	h.signIn(d, testKey)
	_ = os.MkdirAll(filepath.Join(h.dir, ".marquekey"), 0o755)
	_ = os.WriteFile(filepath.Join(h.dir, ".marquekey", "context.json"), []byte(`{"version":1,"product":"acme","mode":"test"}`), 0o644)
	session := connectClient(t, newTestServer(t, h, Options{}), nil)
	_, envelope := callTool(t, session, "search_licenses", nil)
	if dig(envelope, "context", "product") != "acme" || dig(envelope, "context", "mode") != "test" || d.last("GET", "/v1/licenses").query["productId"][0] != productID {
		t.Fatalf("envelope = %v", envelope)
	}
	if d.last("GET", "/v1/licenses").mode != "test" || d.last("GET", "/v1/licenses").query["limit"][0] != "20" {
		t.Fatalf("calls = %+v", d.last("GET", "/v1/licenses"))
	}
}

func TestAReplacedBinaryAnswersServerRestartRequiredWithoutCallingTheAPI(t *testing.T) {
	d, h := newDevAPI(t), newHarness(t)
	h.signIn(d, testKey)
	binary := filepath.Join(t.TempDir(), "marquekey")
	_ = os.WriteFile(binary, []byte("v1"), 0o755)
	server := newTestServer(t, h, Options{Executable: binary})
	_ = os.WriteFile(binary, []byte("version two"), 0o755)
	session := connectClient(t, server, nil)
	_, envelope := callTool(t, session, "list_products", nil)
	if dig(envelope, "error", "code") != "server_restart_required" || dig(envelope, "error", "category") != CategoryIncompatible || d.count("GET", "/v1/products") != 0 {
		t.Fatalf("envelope = %v", envelope)
	}
}

func TestCredentialExpiringIsOnlyInTheFirstResponseOfTheDay(t *testing.T) {
	d, h := newDevAPI(t), newHarness(t)
	d.expiresAt = time.Now().Add(5 * 24 * time.Hour)
	h.signIn(d, testKey)
	server := newTestServer(t, h, Options{})
	count := func() int {
		call := server.newCall(&sdk.CallToolRequest{Params: &sdk.CallToolParamsRaw{}}, nil)
		if _, err := call.Connect(context.Background()); err != nil {
			t.Fatal(err)
		}
		found := 0
		for _, warning := range call.Warnings {
			if warning.Code == "credential_expiring" {
				found++
			}
		}
		return found
	}
	if count() != 1 || count() != 0 {
		t.Fatal("credential_expiring repeats in the same day")
	}
	h.now = h.now.Add(24 * time.Hour)
	if count() != 1 {
		t.Fatal("credential_expiring does not come back the next day")
	}
}

func TestToolsListOnlyTheCapabilitiesOfTheSpec(t *testing.T) {
	session := connectClient(t, newTestServer(t, newHarness(t), Options{}), nil)
	capabilities := session.InitializeResult().Capabilities
	if capabilities.Logging != nil || capabilities.Tools == nil || capabilities.Tools.ListChanged || capabilities.Resources != nil || capabilities.Prompts != nil {
		t.Fatalf("capabilities = %+v", capabilities)
	}
	tools, _ := session.ListTools(context.Background(), nil)
	for _, tool := range tools.Tools {
		if tool.OutputSchema == nil || tool.Annotations == nil || tool.Annotations.OpenWorldHint == nil || *tool.Annotations.OpenWorldHint {
			t.Errorf("%s: %+v", tool.Name, tool.Annotations)
		}
	}
}

func TestFitTrimsAThousandItemListWithFewSerializations(t *testing.T) {
	calls := 0
	keep := largestFit(500, func(keep int) bool {
		calls++
		return keep <= 123
	})
	if keep != 123 || calls >= 15 {
		t.Fatalf("keep %d in %d calls", keep, calls)
	}
	items := []any{}
	for index := range 500 {
		items = append(items, map[string]any{"index": index, "pad": strings.Repeat("x", 1024)})
	}
	data := Fit(&Envelope{OK: true, Result: map[string]any{"data": items}, Warnings: []Warning{}}, MaxResponseBytes)
	var parsed map[string]any
	_ = json.Unmarshal(data, &parsed)
	result := parsed["result"].(map[string]any)
	kept := len(result["data"].([]any))
	if len(data) > MaxResponseBytes || kept == 0 || int(result["omitted"].(float64)) != 500-kept {
		t.Fatalf("%d bytes, kept %d", len(data), kept)
	}
}

func TestEveryCodeOfTheMCPIsInTheCLICatalogWithItsDocsPage(t *testing.T) {
	for code := range ownCodes {
		if output.DocURL(code) != "https://docs.marquekey.com/errors/"+code {
			t.Errorf("%s is not in the CLI error catalog", code)
		}
	}
}
