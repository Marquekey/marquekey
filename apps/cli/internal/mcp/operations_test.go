package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/api"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func testIndex(t *testing.T) *Index {
	t.Helper()
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	return NewIndex(document)
}

func idsOf(items []*indexed) []string {
	ids := []string{}
	for _, item := range items {
		ids = append(ids, item.operation.OperationID)
	}
	return ids
}

func TestTheSearchScoresTokensWithSynonyms(t *testing.T) {
	index := testIndex(t)
	if top := idsOf(index.Search("suspend license"))[:3]; !strings.Contains(strings.Join(top, ","), "licenses.suspend") {
		t.Fatalf("suspend license = %v", top)
	}
	if found := idsOf(index.Search("remove customer"))[:5]; !strings.Contains(strings.Join(found, ","), "customers.delete") {
		t.Fatalf("remove customer = %v", found)
	}
	missing := []string{}
	for _, item := range index.operations {
		if item.excluded != "" {
			continue
		}
		if !strings.Contains(","+strings.Join(idsOf(index.Search(item.operation.OperationID)), ",")+",", ","+item.operation.OperationID+",") {
			missing = append(missing, item.operation.OperationID)
		}
	}
	if len(missing) > 0 {
		t.Fatalf("not found by their operationId: %v", missing)
	}
}

func TestEveryOperationWithSecretsIsOutsideTheCorpus(t *testing.T) {
	index := testIndex(t)
	for _, item := range index.operations {
		if len(item.operation.Secrets) > 0 && item.excluded != "secrets" {
			t.Errorf("%s carries %v and is in the corpus", item.operation.OperationID, item.operation.Secrets)
		}
	}
	for _, id := range []string{"apiKeys.create", "licenses.create", "licenses.rotateKey", "webhooks.create", "webhooks.rotateSecret", "roots.backup"} {
		if index.byID[id] == nil || index.byID[id].excluded != "secrets" {
			t.Errorf("%s: %+v", id, index.byID[id])
		}
	}
	if index.byID["devListen.stream"].excluded != "stream" {
		t.Fatal("the listen stream is in the corpus")
	}
}

func TestSecretsAreOutsideCallOperationWithAWarningAndTheCommandOfTheCLI(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectClient(t, server, accepting(""))
	_, search := callTool(t, session, "search_operations", map[string]any{"query": "create api key"})
	for _, operation := range dig(search, "result", "operations").([]any) {
		if dig(operation, "operationId") == "apiKeys.create" {
			t.Fatalf("api key creation listed: %v", search)
		}
	}
	warning := dig(search, "warnings").([]any)[0]
	if dig(warning, "code") != "operation_excluded" || !strings.Contains(dig(warning, "message").(string), "marquekey api") {
		t.Fatalf("warning = %v", warning)
	}
	_, rotate := callTool(t, session, "call_operation", map[string]any{"operationId": "webhooks.rotateSecret", "params": map[string]any{"id": "whk_01J0000000000000000000000A"}})
	next := dig(rotate, "error", "next").([]any)[0]
	if dig(rotate, "error", "code") != "operation_not_available_in_mcp" || dig(next, "command") != "marquekey api webhooks rotate-secret whk_01J0000000000000000000000A --body -" || dig(next, "for") != ForUser {
		t.Fatalf("rotate = %v", rotate)
	}
	_, injected := callTool(t, session, "call_operation", map[string]any{"operationId": "webhooks.rotateSecret", "params": map[string]any{"id": "whk_1;rm -rf ~"}})
	if dig(injected, "error", "code") != "invalid_arguments" {
		t.Fatalf("an id that is not an id reached the command: %v", injected)
	}
	_, stream := callTool(t, session, "call_operation", map[string]any{"operationId": "devListen.stream", "params": map[string]any{"events": "license.*; touch x"}})
	if command := dig(dig(stream, "error", "next").([]any)[0], "command"); command != "marquekey api dev-listen stream --events 'license.*; touch x'" {
		t.Fatalf("stream command = %v", command)
	}
	if d.writes() != 0 {
		t.Fatal("an excluded operation reached the API")
	}
}

func TestReadOperationRejectsEveryWriteAndCallOperationEveryRead(t *testing.T) {
	_, _, server := signedIn(t, testKey, Options{})
	session := connectClient(t, server, nil)
	_, write := callTool(t, session, "read_operation", map[string]any{"operationId": "licenses.suspend", "params": map[string]any{"id": licenseID}})
	if dig(write, "error", "code") != "invalid_arguments" || dig(dig(write, "error", "next").([]any)[0], "tool") != "call_operation" {
		t.Fatalf("write = %v", write)
	}
	_, read := callTool(t, session, "call_operation", map[string]any{"operationId": "licenses.list"})
	if dig(read, "error", "code") != "invalid_arguments" || dig(dig(read, "error", "next").([]any)[0], "tool") != "read_operation" {
		t.Fatalf("read = %v", read)
	}
	for _, item := range testIndex(t).operations {
		if Writes(item.operation) && item.operation.Method == http.MethodGet {
			t.Fatalf("%s is a GET that writes", item.operation.OperationID)
		}
	}
}

func TestReadOperationSendsTheModeKeepsFieldsAndFollowsTheCursor(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.on("GET /v1/customers", func(call recorded) (int, any) {
		if len(call.query["cursor"]) > 0 {
			return 200, map[string]any{"data": []any{map[string]any{"id": "cus_2", "name": "B"}}, "nextCursor": nil}
		}
		return 200, map[string]any{"data": []any{map[string]any{"id": "cus_1", "name": "A"}}, "nextCursor": "c2"}
	})
	session := connectClient(t, server, nil)
	_, one := callTool(t, session, "read_operation", map[string]any{"operationId": "customers.list", "fields": []string{"id"}})
	if dig(one, "result", "nextCursor") != "c2" || dig(one, "result", "truncated") != true || dig(dig(one, "result", "response", "data").([]any)[0], "name") != nil {
		t.Fatalf("one = %v", one)
	}
	_, all := callTool(t, session, "read_operation", map[string]any{"operationId": "customers.list", "all": true})
	if data := dig(all, "result", "response", "data").([]any); len(data) != 2 || dig(all, "result", "nextCursor") != nil {
		t.Fatalf("all = %v", all)
	}
}

func TestDescribeOperationFitsInFourKilobytesAndSecretsAreOutside(t *testing.T) {
	session := connectClient(t, newTestServer(t, newHarness(t), Options{}), nil)
	_, excluded := callTool(t, session, "describe_operation", map[string]any{"operationId": "licenses.create"})
	if dig(excluded, "error", "code") != "operation_not_available_in_mcp" {
		t.Fatalf("excluded = %v", excluded)
	}
	result, envelope := callTool(t, session, "describe_operation", map[string]any{"operationId": "licenses.update"})
	text := result.Content[0].(*sdk.TextContent).Text
	if len(text) > 4096 || dig(envelope, "result", "example", "tool") != "call_operation" || dig(envelope, "result", "body", "contractEndsAt") == nil {
		t.Fatalf("%d bytes: %v", len(text), envelope)
	}
	_, goLive := callTool(t, session, "describe_operation", map[string]any{"operationId": "products.goLive"})
	if dig(goLive, "result", "dashboardOnly") != true {
		t.Fatalf("goLive = %v", goLive)
	}
	_, unknown := callTool(t, session, "describe_operation", map[string]any{"operationId": "licenses.suspnd"})
	if dig(unknown, "error", "code") != "not_found" || len(dig(unknown, "error", "suggestions").([]any)) == 0 {
		t.Fatalf("unknown = %v", unknown)
	}
}

func TestADeleteWithoutElicitationGivesTheCommandOfTheCLIForTheUserAndChangesNothing(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, envelope := callTool(t, session, "call_operation", map[string]any{"operationId": "customers.delete", "params": map[string]any{"id": customerID}})
	next := dig(envelope, "error", "next").([]any)[0]
	if dig(envelope, "error", "code") != "human_confirmation_required" || dig(next, "command") != "marquekey api customers delete "+customerID+" --mode test" || dig(next, "for") != ForUser {
		t.Fatalf("envelope = %v", envelope)
	}
	_, revoke := callTool(t, session, "call_operation", map[string]any{"operationId": "licenses.revoke", "params": map[string]any{"id": licenseID}})
	if dig(revoke, "error", "code") != "human_confirmation_required" || d.writes() != 0 {
		t.Fatalf("revoke = %v", revoke)
	}
}

func TestYankingOrPurgingAnArtifactThroughCallOperationNeedsThePersonInTestMode(t *testing.T) {
	const artifactID = "art_01J0000000000000000000000A"
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	for _, operationID := range []string{"artifacts.yank", "artifacts.purge"} {
		_, envelope := callTool(t, session, "call_operation", map[string]any{"operationId": operationID, "params": map[string]any{"id": artifactID}})
		if dig(envelope, "error", "code") != "human_confirmation_required" || d.writes() != 0 {
			t.Fatalf("%s without a form = %v", operationID, envelope)
		}
	}
	d.on("POST /v1/artifacts/"+artifactID+"/yank", func(recorded) (int, any) { return 200, map[string]any{"id": artifactID, "status": "yanked"} })
	var schema any
	options := &sdk.ClientOptions{ElicitationHandler: func(ctx context.Context, req *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		schema = req.Params.RequestedSchema
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true, "typeToConfirm": artifactID}}, nil
	}}
	form := connectVersion(t, server, "2025-11-25", options)
	_, done := callTool(t, form, "call_operation", map[string]any{"operationId": "artifacts.yank", "params": map[string]any{"id": artifactID}, "body": map[string]any{"reason": "broken build"}})
	data, _ := json.Marshal(schema)
	if done["ok"] != true || !strings.Contains(string(data), "Type "+artifactID+" to confirm") || d.count("POST", "/v1/artifacts/"+artifactID+"/yank") != 1 {
		t.Fatalf("done = %v, schema = %s", done, data)
	}
}

func TestSigningABrandInChainModePointsTheUserToBrandSign(t *testing.T) {
	const brandID = "dbr_01J0000000000000000000000A"
	d, _, server := signedIn(t, testKey, Options{})
	d.on("POST /v1/distribution/brands/"+brandID+"/sign", func(recorded) (int, any) {
		return 409, map[string]any{"code": "distribution_root_signature_required", "message": "sign this brand in the root app", "status": 409,
			"nextStep": "Sign the request of this response in the root app and send the token back", "request": map[string]any{"kid": "dis_01", "sub": brandID, "ver": 3}}
	})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	_, envelope := callTool(t, session, "call_operation", map[string]any{"operationId": "distribution.signBrand", "params": map[string]any{"id": brandID}, "body": map[string]any{}})
	next, _ := dig(envelope, "error", "next").([]any)
	if dig(envelope, "error", "code") != "distribution_root_signature_required" || dig(envelope, "error", "request", "sub") != brandID || len(next) != 1 || dig(next[0], "command") != "marquekey brand sign "+brandID || dig(next[0], "for") != ForUser {
		t.Fatalf("envelope = %v", envelope)
	}
}

func TestAnIrreversibleCallAsksToTypeTheIDInTheForm(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	var schema any
	options := &sdk.ClientOptions{ElicitationHandler: func(ctx context.Context, req *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		schema = req.Params.RequestedSchema
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true, "typeToConfirm": "lic_wrong"}}, nil
	}}
	session := connectVersion(t, server, "2025-11-25", options)
	_, wrong := callTool(t, session, "call_operation", map[string]any{"operationId": "licenses.revoke", "params": map[string]any{"id": licenseID}})
	data, _ := json.Marshal(schema)
	if dig(wrong, "error", "code") != "confirmation_mismatch" || !strings.Contains(string(data), "Type "+licenseID+" to confirm") || d.writes() != 0 {
		t.Fatalf("wrong = %v, schema = %s", wrong, data)
	}
	right := connectVersion(t, server, "2025-11-25", accepting(licenseID))
	_, done := callTool(t, right, "call_operation", map[string]any{"operationId": "licenses.revoke", "params": map[string]any{"id": licenseID}})
	if done["ok"] != true || d.count("POST", "/v1/licenses/"+licenseID+"/revoke") != 1 || dig(done, "result", "response", "status") != "revoked" {
		t.Fatalf("done = %v", done)
	}
}

func TestGoLiveAndDeletingTestDataGivePanelSessionRequiredFromTheAPI(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{AllowLive: true})
	var asked string
	live := connectVersion(t, server, "2025-11-25", &sdk.ClientOptions{ElicitationHandler: func(_ context.Context, req *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		asked = req.Params.Message
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true}}, nil
	}})
	_, goLive := callTool(t, live, "call_operation", map[string]any{"operationId": "products.goLive", "params": map[string]any{"id": productID}})
	if !strings.Contains(asked, "dashboard") || !strings.Contains(asked, "in live mode") {
		t.Fatalf("form = %q", asked)
	}
	if dig(goLive, "error", "code") != "panel_session_required" || dig(goLive, "error", "status") != float64(401) || dig(goLive, "error", "category") != CategoryAuth {
		t.Fatalf("goLive = %v", goLive)
	}
	if next := dig(goLive, "error", "next").([]any); dig(next[0], "url") != d.server.URL || dig(next[0], "for") != ForUser {
		t.Fatalf("next = %v", next)
	}
	form := connectVersion(t, server, "2025-11-25", accepting("testData.purge"))
	_, purge := callTool(t, form, "call_operation", map[string]any{"operationId": "testData.purge", "params": map[string]any{"product": productID, "confirm": "acme"}})
	if dig(purge, "error", "code") != "panel_session_required" || dig(purge, "error", "status") != float64(401) {
		t.Fatalf("purge = %v", purge)
	}
	if d.count("POST", "/v1/products/"+productID+"/modes/live/activate") != 1 || d.count("DELETE", "/v1/test-data") != 1 {
		t.Fatal("the calls did not reach the API")
	}
}

func TestAPathParameterThatClimbsThePathIsRejected(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectClient(t, server, nil)
	for _, id := range []string{"..", ".", ""} {
		_, envelope := callTool(t, session, "read_operation", map[string]any{"operationId": "licenses.get", "params": map[string]any{"id": id}})
		if dig(envelope, "error", "code") != "invalid_arguments" {
			t.Fatalf("%q: %v", id, envelope)
		}
	}
	if d.count("GET", "/v1/licenses/..") != 0 {
		t.Fatal("the path reached the API")
	}
}

func TestCallOperationSendsTheConfirmationAsIdempotencyKey(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.on("POST /v1/customers", func(recorded) (int, any) { return 201, map[string]any{"id": "cus_9"} })
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "call_operation", map[string]any{"operationId": "customers.create", "body": map[string]any{"name": "Hooli"}})
	id := dig(preview, "result", "confirmationId").(string)
	_, done := callTool(t, session, "call_operation", map[string]any{"operationId": "customers.create", "body": map[string]any{"name": "Hooli"}, "confirmationId": id})
	call := d.last("POST", "/v1/customers")
	if done["ok"] != true || call.body["name"] != "Hooli" || call.header.Get("Idempotency-Key") != id {
		t.Fatalf("done = %v, call = %+v", done, call)
	}
}
