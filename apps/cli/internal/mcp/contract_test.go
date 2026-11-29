package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

var annotationTable = map[string][3]bool{
	"get_context": {true, false, true}, "search_operations": {true, false, true}, "describe_operation": {true, false, true},
	"read_operation": {true, false, true}, "call_operation": {false, true, false},
	"list_products": {true, false, true}, "get_catalog": {true, false, true}, "search_customers": {true, false, true},
	"get_customer": {true, false, true}, "search_licenses": {true, false, true}, "get_license": {true, false, true},
	"list_activations": {true, false, true}, "get_usage": {true, false, true}, "list_events": {true, false, true},
	"explain_activation_failure": {true, false, true},
	"create_license":             {false, false, false}, "suspend_license": {false, false, false}, "resume_license": {false, false, false},
	"rotate_license_key": {false, true, false}, "deactivate_activation": {false, false, false},
	"list_payment_links": {true, false, true}, "create_payment_link": {false, false, false}, "cancel_payment_link": {false, true, false},
	"search_orders": {true, false, true}, "get_order": {true, false, true}, "get_subscription": {true, false, true},
	"explain_payment": {true, false, true}, "explain_webhook_delivery": {true, false, true},
	"extend_trial": {false, false, false}, "move_trial_to_sales": {false, false, false},
	"get_report": {true, false, true}, "list_artifacts": {true, false, true},
	"publish_artifact": {false, false, false}, "yank_artifact": {false, true, false},
}

func listTools(t *testing.T) []*sdk.Tool {
	t.Helper()
	session := connectClient(t, newTestServer(t, newHarness(t), Options{}), nil)
	tools, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return tools.Tools
}

func TestToolsListHasTheToolsOfOneRegistryWithTheAnnotationsOfTheSpec(t *testing.T) {
	tools := listTools(t)
	names := []string{}
	for _, tool := range tools {
		names = append(names, tool.Name)
		want, ok := annotationTable[tool.Name]
		if !ok {
			t.Errorf("%s is not a tool of the spec", tool.Name)
			continue
		}
		got := [3]bool{tool.Annotations.ReadOnlyHint, *tool.Annotations.DestructiveHint, tool.Annotations.IdempotentHint}
		if got != want || *tool.Annotations.OpenWorldHint {
			t.Errorf("%s: %v, want %v", tool.Name, got, want)
		}
		own := strings.TrimSuffix(tool.Description, writeSentence)
		if !strings.Contains(own, ".") || len(strings.Split(strings.TrimSuffix(own, "."), ". ")) > 3 {
			t.Errorf("%s: the description is longer than when to use it, what it returns and what it does not do: %s", tool.Name, tool.Description)
		}
	}
	if len(tools) != len(Tools()) || len(tools) != len(annotationTable) || !sort.StringsAreSorted(names) {
		t.Fatalf("tools = %v", names)
	}
}

func TestWhatToolsListGivesTheModelFitsTheBudget(t *testing.T) {
	total := 0
	for _, tool := range listTools(t) {
		data, _ := json.Marshal(map[string]any{"name": tool.Name, "description": tool.Description, "inputSchema": tool.InputSchema})
		total += len(data) / CharactersPerToken
	}
	if total > ToolBudgetTokens {
		t.Fatalf("%d tokens, over %d", total, ToolBudgetTokens)
	}
	t.Logf("tools/list costs %d tokens of %d", total, ToolBudgetTokens)
}

func TestNoToolTakesASecretValueAndOutputSchemasDoNotRepeatTheError(t *testing.T) {
	forbidden := []string{"secret", "password", "token", "licenseKey", "privateKey", "signingSecret", "secretKey"}
	for _, tool := range listTools(t) {
		data, _ := json.Marshal(tool.InputSchema)
		var schema struct {
			Properties map[string]any `json:"properties"`
		}
		_ = json.Unmarshal(data, &schema)
		for name, argument := range schema.Properties {
			if slices.Contains(forbidden, name) {
				t.Errorf("%s takes %s", tool.Name, name)
			}
			if description, _ := argument.(map[string]any)["description"].(string); description == "" {
				t.Errorf("%s has an argument without description", tool.Name)
			}
		}
		output, _ := json.Marshal(tool.OutputSchema)
		if strings.Contains(string(output), "retryAfter") || strings.Contains(string(output), "suggestions") {
			t.Errorf("%s repeats the fields of the error: %s", tool.Name, output)
		}
	}
}

func compileOutput(t *testing.T, tool *sdk.Tool) *jsonschema.Schema {
	t.Helper()
	data, _ := json.Marshal(tool.OutputSchema)
	document, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	compiler := jsonschema.NewCompiler()
	if err := compiler.AddResource(tool.Name+".json", document); err != nil {
		t.Fatal(err)
	}
	schema, err := compiler.Compile(tool.Name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	return schema
}

func TestEveryToolAnswersAnEnvelopeThatFitsItsOutputSchema(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	salesAPI(d, []any{order("paid", nil)}, []any{subscription("active", nil)})
	webhookAPI(d, delivery("failed", "unreachable", nil))
	session := connectVersion(t, server, "2025-03-26", nil)
	tools, _ := session.ListTools(context.Background(), nil)
	arguments := map[string]map[string]any{
		"search_operations": {"query": "list licenses"}, "describe_operation": {"operationId": "licenses.list"}, "read_operation": {"operationId": "licenses.list"},
		"call_operation": {"operationId": "licenses.suspend", "params": map[string]any{"id": licenseID}}, "get_catalog": {"product": "acme"},
		"get_customer": {"customer": customerID}, "get_license": {"license": licenseID}, "list_activations": {"license": licenseID},
		"get_usage": {"license": licenseID}, "explain_activation_failure": {"license": licenseID}, "create_license": {"customer": customerID, "plan": planID},
		"suspend_license": {"license": licenseID}, "resume_license": {"license": licenseID}, "rotate_license_key": {"license": licenseID},
		"deactivate_activation": {"activation": "act_01J0000000000000000000000A"},
		"create_payment_link":   {"customer": customerID, "plan": planID, "term": "fixed", "amount": 4900}, "cancel_payment_link": {"paymentLink": linkID},
		"get_order": {"order": orderID}, "get_subscription": {"license": licenseID}, "explain_payment": {"order": orderID},
		"explain_webhook_delivery": {"webhook": hookID}, "extend_trial": {"trial": trialID, "seconds": 60}, "move_trial_to_sales": {"trial": trialID, "plan": planID},
		"get_report": {"kind": "emission"}, "publish_artifact": {"artifact": artifactID}, "yank_artifact": {"artifact": artifactID},
	}
	for _, tool := range tools.Tools {
		schema := compileOutput(t, tool)
		result, err := session.CallTool(context.Background(), &sdk.CallToolParams{Name: tool.Name, Arguments: arguments[tool.Name]})
		if err != nil {
			t.Fatalf("%s: %v", tool.Name, err)
		}
		if result.IsError && dig(result.StructuredContent, "error", "code") != "human_confirmation_required" {
			t.Errorf("%s: %v", tool.Name, result.StructuredContent)
		}
		data, _ := json.Marshal(result.StructuredContent)
		instance, _ := jsonschema.UnmarshalJSON(bytes.NewReader(data))
		if err := schema.Validate(instance); err != nil {
			t.Errorf("%s: %v\n%s", tool.Name, err, data)
		}
	}
}

func TestTheCatalogOfCommandsJSONIsTheOneOfTheServer(t *testing.T) {
	catalog := newTestServer(t, newHarness(t), Options{}).Catalog()
	if len(catalog.Tools) != len(Tools()) || len(catalog.Codes) != len(ownCodes)+len(notices) {
		t.Fatalf("catalog = %d tools, %d codes", len(catalog.Tools), len(catalog.Codes))
	}
}

func TestTheRegistrationIsPrintedForEachClientWithTheFlagsOfTheServer(t *testing.T) {
	h := newHarness(t)
	a := h.app()
	a.Flags.Profile, a.Flags.Mode = "agent", "test"
	registrations := Registrations(a, "/opt/bin/marquekey", "/work/app", true)
	clients := []string{}
	for _, registration := range registrations {
		clients = append(clients, registration.Client)
	}
	if strings.Join(clients, ",") != "Claude Code,Cursor,VS Code,Claude Desktop" {
		t.Fatalf("clients = %v", clients)
	}
	if registrations[0].Command != "claude mcp add marquekey -- marquekey mcp --profile agent --mode test --allow-live" {
		t.Fatal(registrations[0].Command)
	}
	desktop, _ := json.Marshal(registrations[3].Config)
	if !strings.Contains(string(desktop), `"command":"/opt/bin/marquekey"`) || !strings.Contains(string(desktop), `"--dir","/work/app"`) {
		t.Fatalf("desktop = %s", desktop)
	}
	code, _ := json.Marshal(registrations[2].Config)
	if !strings.Contains(string(code), `"servers":{"marquekey":{"args":["mcp","--profile","agent","--mode","test","--allow-live"],"command":"marquekey","type":"stdio"}}`) {
		t.Fatalf("vs code = %s", code)
	}
}

func TestEveryCodeTheMCPProducesIsInItsCatalog(t *testing.T) {
	files, _ := os.ReadDir(".")
	found := 0
	for _, file := range files {
		if !strings.HasSuffix(file.Name(), ".go") || strings.HasSuffix(file.Name(), "_test.go") || strings.HasSuffix(file.Name(), "_gen.go") {
			continue
		}
		parsed, err := parser.ParseFile(token.NewFileSet(), file.Name(), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(parsed, func(node ast.Node) bool {
			var value ast.Expr
			switch typed := node.(type) {
			case *ast.KeyValueExpr:
				if key, ok := typed.Key.(*ast.Ident); ok && key.Name == "Code" {
					value = typed.Value
				}
			case *ast.CallExpr:
				if name, ok := typed.Fun.(*ast.Ident); ok && name.Name == "Fail" && len(typed.Args) > 0 {
					value = typed.Args[0]
				}
				if selector, ok := typed.Fun.(*ast.SelectorExpr); ok && selector.Sel.Name == "Warn" && len(typed.Args) > 0 {
					value = typed.Args[0]
				}
			}
			literal, ok := value.(*ast.BasicLit)
			if !ok || literal.Kind != token.STRING {
				return true
			}
			code, _ := strconv.Unquote(literal.Value)
			found++
			if _, own := ownCodes[code]; !own && notices[code] == "" {
				t.Errorf("%s produces %s, which is not in ownCodes nor notices", file.Name(), code)
			}
			return true
		})
	}
	if found == 0 {
		t.Fatal("no codes found")
	}
}
