package main

import (
	"context"
	"io"
	"strings"
	"testing"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type agentStep struct {
	tool     string
	args     map[string]any
	confirms bool
	check    func(t *testing.T, result map[string]any)
}

func field(value any, path ...string) any {
	for _, key := range path {
		object, _ := value.(map[string]any)
		value = object[key]
	}
	return value
}

func TestAScriptedAgentDrivesMarquekeyMCPOverStdio(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.env["MARQUEKEY_URL"] = fake.server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_sk_test_good"
	license := map[string]any{"id": "lic_01J0000000000000000000000A", "productId": "prod_01J0000000000000000000000A", "customerId": "cus_01J0000000000000000000000A", "planId": "pln_01J0000000000000000000000A", "status": "suspended", "suspensionReason": "manual", "term": "fixed", "effective": map[string]any{"maxActivations": 2}}
	fake.on("GET /v1/licenses", 200, page(license))
	fake.on("GET /v1/licenses/lic_01J0000000000000000000000A", 200, license)
	fake.on("GET /v1/usage/licenses/lic_01J0000000000000000000000A", 200, map[string]any{"activations": []any{}})
	fake.on("GET /v1/events", 200, page())
	fake.on("GET /v1/dev/request-logs", 200, page())
	fake.on("POST /v1/licenses/lic_01J0000000000000000000000A/resume", 200, map[string]any{"id": "lic_01J0000000000000000000000A", "status": "active"})
	fake.on("POST /v1/products/prod_01J0000000000000000000000A/modes/live/activate", 401, map[string]any{"code": "panel_session_required", "message": "this action needs a signed-in dashboard session"})

	serverIn, agentOut := io.Pipe()
	agentIn, serverOut := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	exit := make(chan int, 1)
	go func() {
		code := run(ctx, []string{"marquekey", "mcp", "--dir", t.TempDir()}, func(name string) string { return h.env[name] }, serverIn, serverOut, io.Discard, terminals{stdinFd: -1})
		_ = serverOut.Close()
		exit <- code
	}()
	client := sdk.NewClient(&sdk.Implementation{Name: "scripted-agent", Version: "1.0.0"}, nil)
	session, err := client.Connect(ctx, &sdk.IOTransport{Reader: agentIn, Writer: agentOut}, &sdk.ClientSessionOptions{ProtocolVersion: "2025-06-18"})
	if err != nil {
		t.Fatal(err)
	}
	confirmation := ""
	steps := []agentStep{
		{"get_context", map[string]any{}, false, func(t *testing.T, result map[string]any) {
			if field(result, "result", "context", "mode") != "test" || field(result, "result", "client", "elicitation", "form") != false {
				t.Fatalf("context = %v", result)
			}
		}},
		{"search_operations", map[string]any{"query": "resume license"}, false, func(t *testing.T, result map[string]any) {
			first := field(result, "result", "operations").([]any)[0]
			if field(first, "operationId") != "licenses.resume" || field(first, "writes") != true {
				t.Fatalf("search = %v", result)
			}
		}},
		{"search_licenses", map[string]any{"status": "suspended"}, false, func(t *testing.T, result map[string]any) {
			if field(field(result, "result", "licenses").([]any)[0], "id") != "lic_01J0000000000000000000000A" {
				t.Fatalf("licenses = %v", result)
			}
		}},
		{"explain_activation_failure", map[string]any{"license": "lic_01J0000000000000000000000A"}, false, func(t *testing.T, result map[string]any) {
			if field(result, "result", "cause", "code") != "server_status.suspended" || field(field(result, "result", "next").([]any)[0], "tool") != "resume_license" {
				t.Fatalf("explain = %v", result)
			}
		}},
		{"resume_license", map[string]any{"license": "lic_01J0000000000000000000000A"}, false, func(t *testing.T, result map[string]any) {
			confirmation, _ = field(result, "result", "confirmationId").(string)
			if field(result, "result", "status") != "preview" || len(fake.find("POST", "/v1/licenses/lic_01J0000000000000000000000A/resume")) != 0 {
				t.Fatalf("preview = %v", result)
			}
		}},
		{"resume_license", nil, true, func(t *testing.T, result map[string]any) {
			if field(result, "ok") != true || len(fake.find("POST", "/v1/licenses/lic_01J0000000000000000000000A/resume")) != 1 {
				t.Fatalf("resume = %v", result)
			}
		}},
		{"call_operation", map[string]any{"operationId": "products.goLive", "params": map[string]any{"id": "prod_01J0000000000000000000000A"}}, false, func(t *testing.T, result map[string]any) {
			if field(result, "error", "code") != "live_writes_disabled" || len(fake.find("POST", "/v1/products/prod_01J0000000000000000000000A/modes/live/activate")) != 0 {
				t.Fatalf("go live = %v", result)
			}
		}},
	}
	for _, step := range steps {
		args := step.args
		if step.confirms {
			args = map[string]any{"confirmationId": confirmation}
		}
		result, err := session.CallTool(ctx, &sdk.CallToolParams{Name: step.tool, Arguments: args})
		if err != nil {
			t.Fatalf("%s: %v", step.tool, err)
		}
		structured, _ := result.StructuredContent.(map[string]any)
		if text := result.Content[0].(*sdk.TextContent).Text; !strings.HasPrefix(text, "{") {
			t.Fatalf("%s: %s", step.tool, text)
		}
		step.check(t, structured)
	}
	_ = session.Close()
	_ = agentOut.Close()
	if code := <-exit; code != 0 {
		t.Fatalf("exit %d", code)
	}
}

func TestMCPInstallPrintsTheRegistrationWithoutEditingAnything(t *testing.T) {
	h := newHarness(t)
	printed := h.run(t, terminals{}, "", "mcp", "install", "--print", "--profile", "agent")
	clients := printed.result(t)["clients"].([]any)
	if len(clients) != 4 || field(clients[0], "command") != "claude mcp add marquekey -- marquekey mcp --profile agent" {
		t.Fatalf("printed = %s", printed.stdout)
	}
	refused := h.run(t, terminals{}, "", "mcp", "install")
	if refused.code != 2 || refused.errorCode(t) != "invalid_flag" {
		t.Fatalf("refused = %d %s", refused.code, refused.stdout)
	}
}
