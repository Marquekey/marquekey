package mcp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const suspendPath = "/v1/licenses/" + licenseID + "/suspend"

func signedIn(t *testing.T, token string, options Options) (*devAPI, *harness, *Server) {
	t.Helper()
	d, h := newDevAPI(t), newHarness(t)
	h.signIn(d, token)
	return d, h, newTestServer(t, h, options)
}

func TestWithoutElicitationAWriteIsAPreviewAndTheSecondCallWithTheIDRunsItOnce(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	if dig(preview, "result", "status") != "preview" || d.writes() != 0 {
		t.Fatalf("preview = %v", preview)
	}
	id := dig(preview, "result", "confirmationId").(string)
	next := dig(preview, "result", "next").([]any)[0]
	if !strings.HasPrefix(id, "mcf_") || len(id) != 36 || dig(next, "arguments", "confirmationId") != id || dig(preview, "result", "target", "mode") != "test" {
		t.Fatalf("preview = %v", preview)
	}
	if !strings.Contains(dig(preview, "result", "summary").(string), "now active") || dig(preview, "result", "request", "path") != suspendPath {
		t.Fatalf("preview = %v", preview)
	}
	result, mismatch := callTool(t, session, "suspend_license", map[string]any{"license": "lic_01J0000000000000000000000Z", "confirmationId": id})
	if !result.IsError || dig(mismatch, "error", "code") != "confirmation_mismatch" || d.writes() != 0 {
		t.Fatalf("mismatch = %v", mismatch)
	}
	_, done := callTool(t, session, "suspend_license", map[string]any{"confirmationId": id})
	if done["ok"] != true || d.count("POST", suspendPath) != 1 || dig(done, "result", "response", "status") != "suspended" {
		t.Fatalf("done = %v", done)
	}
	_, again := callTool(t, session, "suspend_license", map[string]any{"license": licenseID, "confirmationId": id})
	if dig(again, "error", "code") != "confirmation_expired" || d.count("POST", suspendPath) != 1 {
		t.Fatalf("again = %v", again)
	}
}

func TestAConfirmationExpiresAfterTenMinutesAndIsUnknownToANewProcess(t *testing.T) {
	d, h, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-06-18", nil)
	_, preview := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	id := dig(preview, "result", "confirmationId").(string)
	h.now = h.now.Add(ConfirmationLifetime + time.Second)
	_, late := callTool(t, session, "suspend_license", map[string]any{"confirmationId": id})
	if dig(late, "error", "code") != "confirmation_expired" {
		t.Fatalf("late = %v", late)
	}
	h.now = h.now.Add(-ConfirmationLifetime)
	_, fresh := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	other := connectVersion(t, newTestServer(t, h, Options{}), "2025-06-18", nil)
	_, unknown := callTool(t, other, "suspend_license", map[string]any{"confirmationId": dig(fresh, "result", "confirmationId")})
	if dig(unknown, "error", "code") != "confirmation_expired" || d.writes() != 0 {
		t.Fatalf("unknown = %v", unknown)
	}
}

func TestAnIDOfAnotherToolIsUnknown(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	_, other := callTool(t, session, "resume_license", map[string]any{"confirmationId": dig(preview, "result", "confirmationId")})
	if dig(other, "error", "code") != "confirmation_expired" || d.writes() != 0 {
		t.Fatalf("other = %v", other)
	}
}

func TestWithElicitationAWriteRunsInOneCallInEveryProtocolVersion(t *testing.T) {
	for _, version := range []string{"2026-07-28", "2025-11-25", "2025-06-18"} {
		d, _, server := signedIn(t, testKey, Options{})
		session := connectVersion(t, server, version, accepting(""))
		_, envelope := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
		if envelope["ok"] != true || dig(envelope, "result", "status") != "done" || d.count("POST", suspendPath) != 1 {
			t.Fatalf("%s: %v", version, envelope)
		}
	}
}

func TestAReversibleWriteAsksOnlyConfirmWithoutTyping(t *testing.T) {
	_, _, server := signedIn(t, testKey, Options{})
	var schema any
	var message string
	options := &sdk.ClientOptions{ElicitationHandler: func(ctx context.Context, req *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		schema, message = req.Params.RequestedSchema, req.Params.Message
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true}}, nil
	}}
	session := connectVersion(t, server, "2025-11-25", options)
	_, envelope := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	data, _ := json.Marshal(schema)
	if envelope["ok"] != true || strings.Contains(string(data), "typeToConfirm") || !strings.Contains(message, "Suspend license "+licenseID) || !strings.Contains(message, "test mode") {
		t.Fatalf("schema = %s, message = %s, envelope = %v", data, message, envelope)
	}
}

func TestADeclinedFormChangesNothingAndUsesTheID(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	options := &sdk.ClientOptions{ElicitationHandler: func(context.Context, *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		return &sdk.ElicitResult{Action: "decline"}, nil
	}}
	session := connectVersion(t, server, "2026-07-28", options)
	result, envelope := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	if !result.IsError || dig(envelope, "error", "code") != "declined" || dig(envelope, "error", "category") != CategoryConflict || d.writes() != 0 {
		t.Fatalf("envelope = %v", envelope)
	}
}

func TestTheFormOfTheMultiRoundProtocolCarriesTheConfirmationIDAsRequestState(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2026-07-28", &sdk.ClientOptions{
		MultiRoundTrip:     &sdk.MultiRoundTripOptions{Disabled: true},
		ElicitationHandler: func(context.Context, *sdk.ElicitRequest) (*sdk.ElicitResult, error) { return nil, nil },
	})
	first, err := session.CallTool(context.Background(), &sdk.CallToolParams{Name: "suspend_license", Arguments: map[string]any{"license": licenseID}})
	if err != nil || !first.NeedsInput() || !strings.HasPrefix(first.RequestState, "mcf_") || d.writes() != 0 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	retry, err := session.CallTool(context.Background(), &sdk.CallToolParams{Name: "suspend_license", Arguments: map[string]any{"license": licenseID}, RequestState: first.RequestState,
		InputResponses: sdk.InputResponseMap{confirmKey: &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true}}}})
	if err != nil || retry.IsError || d.count("POST", suspendPath) != 1 {
		t.Fatalf("retry = %+v, %v", retry, err)
	}
}

func TestAnIDOfAnEarlierPreviewStillAsksTheFormWhenTheClientHasOne(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	plain := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, plain, "suspend_license", map[string]any{"license": licenseID})
	asked := atomic.Int32{}
	withForm := connectVersion(t, server, "2025-11-25", &sdk.ClientOptions{ElicitationHandler: func(context.Context, *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		asked.Add(1)
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true}}, nil
	}})
	_, envelope := callTool(t, withForm, "suspend_license", map[string]any{"confirmationId": dig(preview, "result", "confirmationId")})
	if envelope["ok"] != true || asked.Load() != 1 || d.count("POST", suspendPath) != 1 {
		t.Fatalf("envelope = %v, asked %d", envelope, asked.Load())
	}
}

func TestACancellationWhileTheFormIsOpenNeverRunsTheChange(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	release := make(chan struct{})
	opened := make(chan struct{})
	session := connectVersion(t, server, "2025-11-25", &sdk.ClientOptions{ElicitationHandler: func(context.Context, *sdk.ElicitRequest) (*sdk.ElicitResult, error) {
		close(opened)
		<-release
		return &sdk.ElicitResult{Action: "accept", Content: map[string]any{"confirm": true}}, nil
	}})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := session.CallTool(ctx, &sdk.CallToolParams{Name: "suspend_license", Arguments: map[string]any{"license": licenseID}})
		done <- err
	}()
	<-opened
	cancel()
	if err := <-done; err == nil {
		t.Fatal("the call was not cancelled")
	}
	close(release)
	time.Sleep(100 * time.Millisecond)
	if d.writes() != 0 {
		t.Fatal("a late accept ran the change")
	}
}

func TestTwoCallsAtOnceWithTheSameConfirmationRunItOnce(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	id := dig(preview, "result", "confirmationId")
	codes := make(chan any, 2)
	for range 2 {
		go func() {
			result, _ := session.CallTool(context.Background(), &sdk.CallToolParams{Name: "suspend_license", Arguments: map[string]any{"confirmationId": id}})
			codes <- dig(result.StructuredContent, "error", "code")
		}()
	}
	first, second := <-codes, <-codes
	if d.count("POST", suspendPath) != 1 || (first != "confirmation_expired") == (second != "confirmation_expired") {
		t.Fatalf("writes %d, codes %v %v", d.count("POST", suspendPath), first, second)
	}
}

func TestLiveWithoutAllowLiveFailsBeforeAnyPreviewAndChangesNothing(t *testing.T) {
	d, _, server := signedIn(t, liveKey, Options{})
	session := connectVersion(t, server, "2025-11-25", accepting(""))
	for _, call := range []struct {
		tool string
		args map[string]any
	}{
		{"suspend_license", map[string]any{"license": licenseID}},
		{"create_license", map[string]any{"customer": customerID, "plan": planID}},
		{"call_operation", map[string]any{"operationId": "licenses.resume", "params": map[string]any{"id": licenseID}}},
	} {
		result, envelope := callTool(t, session, call.tool, call.args)
		if !result.IsError || dig(envelope, "error", "code") != "live_writes_disabled" || dig(envelope, "error", "category") != CategoryPermission {
			t.Fatalf("%s: %v", call.tool, envelope)
		}
		if next := dig(envelope, "error", "next").([]any); dig(next[0], "command") != "marquekey mcp --allow-live" || dig(next[0], "for") != ForUser {
			t.Fatalf("%s: next = %v", call.tool, next)
		}
	}
	if d.writes() != 0 {
		t.Fatalf("%d writes in live", d.writes())
	}
	_, read := callTool(t, session, "get_license", map[string]any{"license": licenseID})
	if read["ok"] != true || d.last("GET", "/v1/licenses/"+licenseID).header.Get("Authorization") != "Bearer "+liveKey {
		t.Fatalf("read = %v", read)
	}
}

func TestLiveWithAllowLiveNeedsAPersonInTheFormAndWithoutOneGivesTheCommand(t *testing.T) {
	d, _, server := signedIn(t, liveKey, Options{AllowLive: true})
	plain := connectVersion(t, server, "2025-03-26", nil)
	for _, call := range []struct {
		tool string
		args map[string]any
	}{
		{"suspend_license", map[string]any{"license": licenseID}},
		{"create_license", map[string]any{"customer": customerID, "plan": planID}},
		{"call_operation", map[string]any{"operationId": "licenses.resume", "params": map[string]any{"id": licenseID}}},
	} {
		result, envelope := callTool(t, plain, call.tool, call.args)
		next, _ := dig(envelope, "error", "next").([]any)
		if !result.IsError || dig(envelope, "error", "code") != "human_confirmation_required" || len(next) == 0 || dig(next[0], "for") != ForUser || !strings.Contains(dig(next[0], "command").(string), "--mode live") {
			t.Fatalf("%s: %v", call.tool, envelope)
		}
	}
	if d.writes() != 0 {
		t.Fatalf("%d writes in live without a person", d.writes())
	}
	form := connectVersion(t, server, "2025-11-25", accepting(""))
	_, done := callTool(t, form, "suspend_license", map[string]any{"license": licenseID})
	if done["ok"] != true || d.count("POST", suspendPath) != 1 || d.last("POST", suspendPath).mode != "live" {
		t.Fatalf("done = %v", done)
	}
}

func TestAnIDOfAPreviewInLiveNeedsThePersonWhenTheClientHasNoForm(t *testing.T) {
	d, _, server := signedIn(t, liveKey, Options{AllowLive: true})
	form := connectVersion(t, server, "2026-07-28", &sdk.ClientOptions{
		MultiRoundTrip:     &sdk.MultiRoundTripOptions{Disabled: true},
		ElicitationHandler: func(context.Context, *sdk.ElicitRequest) (*sdk.ElicitResult, error) { return nil, nil },
	})
	first, err := form.CallTool(context.Background(), &sdk.CallToolParams{Name: "suspend_license", Arguments: map[string]any{"license": licenseID}})
	if err != nil || !first.NeedsInput() || !strings.HasPrefix(first.RequestState, "mcf_") {
		t.Fatalf("first = %+v, %v", first, err)
	}
	plain := connectVersion(t, server, "2025-03-26", nil)
	_, again := callTool(t, plain, "suspend_license", map[string]any{"confirmationId": first.RequestState})
	if dig(again, "error", "code") != "human_confirmation_required" || d.writes() != 0 {
		t.Fatalf("again = %v", again)
	}
}

func TestAPreviewInTestDoesNotRunAfterTheContextMovesToLive(t *testing.T) {
	d, h, server := signedIn(t, testKey, Options{AllowLive: true})
	session := connectVersion(t, server, "2025-03-26", nil)
	_, preview := callTool(t, session, "suspend_license", map[string]any{"license": licenseID})
	_ = os.MkdirAll(filepath.Join(h.dir, ".marquekey"), 0o755)
	_ = os.WriteFile(filepath.Join(h.dir, ".marquekey", "context.json"), []byte(`{"version":1,"mode":"live"}`), 0o644)
	_, moved := callTool(t, session, "suspend_license", map[string]any{"confirmationId": dig(preview, "result", "confirmationId")})
	if dig(moved, "error", "code") != "confirmation_mismatch" || d.writes() != 0 {
		t.Fatalf("moved = %v", moved)
	}
}
