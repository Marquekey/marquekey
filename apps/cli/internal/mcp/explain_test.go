package mcp

import (
	"encoding/json"
	"strings"
	"testing"
)

func explainWith(t *testing.T, d *devAPI, server *Server, args map[string]any) map[string]any {
	t.Helper()
	session := connectClient(t, server, nil)
	result, envelope := callTool(t, session, "explain_activation_failure", args)
	if result.IsError {
		t.Fatalf("envelope = %v", envelope)
	}
	if d.writes() != 0 {
		t.Fatal("explain wrote")
	}
	return envelope
}

func evidenceOf(envelope map[string]any) string {
	data, _ := json.Marshal(dig(envelope, "result", "evidence"))
	return string(data)
}

func nextTools(envelope map[string]any) []string {
	tools := []string{}
	for _, next := range dig(envelope, "result", "next").([]any) {
		tool, _ := dig(next, "tool").(string)
		tools = append(tools, tool)
	}
	return tools
}

func TestExplainInstanceLimitReachedCountsThePlacesAndOffersToFreeOne(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.usage["activations"] = []any{
		map[string]any{"activationId": "act_01J0000000000000000000000A", "status": "active", "reportedAt": "2026-10-29T10:00:00Z"},
		map[string]any{"activationId": "act_01J0000000000000000000000C", "status": "active", "reportedAt": nil},
	}
	d.addLog("/v1/instance/activate", 409, "instance_limit_reached")
	envelope := explainWith(t, d, server, map[string]any{"license": licenseID})
	if dig(envelope, "result", "cause", "code") != "instance_limit_reached" || dig(envelope, "result", "cause", "message") != "The license already has its 2 activations" {
		t.Fatalf("cause = %v", dig(envelope, "result", "cause"))
	}
	if dig(envelope, "result", "places", "active") != float64(2) || !strings.Contains(evidenceOf(envelope), "2 of 2 places") || !strings.Contains(evidenceOf(envelope), "act_01J0000000000000000000000C") {
		t.Fatalf("evidence = %s", evidenceOf(envelope))
	}
	if tools := strings.Join(nextTools(envelope), ","); tools != "list_activations,deactivate_activation,call_operation" {
		t.Fatalf("next = %s", tools)
	}
	if dig(envelope, "result", "cause", "docUrl") != "https://docs.marquekey.com/errors/instance_limit_reached" {
		t.Fatalf("cause = %v", dig(envelope, "result", "cause"))
	}
}

func TestExplainTakeoverRequiredFromTheEpochConflictOfTheInstance(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.addEvent("activation.epoch_conflict", instanceJkt, map[string]any{"activationId": "act_01J0000000000000000000000A", "licenseId": licenseID, "epoch": 3, "takeover": false})
	envelope := explainWith(t, d, server, map[string]any{"jkt": instanceJkt})
	if dig(envelope, "result", "cause", "code") != "takeover_required" || !strings.Contains(evidenceOf(envelope), "reported epoch 3") {
		t.Fatalf("envelope = %v", envelope)
	}
	next := dig(envelope, "result", "next").([]any)[0]
	if !strings.Contains(dig(next, "step").(string), "confirmTakeover") || dig(next, "for") != ForUser {
		t.Fatalf("next = %v", next)
	}
	if d.last("GET", "/v1/events").query["licenseId"][0] != licenseID || d.last("GET", "/v1/dev/request-logs").query["instanceJkt"][0] != instanceJkt {
		t.Fatal("the license of the instance was not followed")
	}
}

func TestExplainModeMismatchFromTheRequestLogsOfTheActivation(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	d.addEvent("activation.created", instanceJkt, map[string]any{"activationId": "act_01J0000000000000000000000A", "licenseId": licenseID})
	d.addLog("/v1/instance/activate", 422, "mode_mismatch")
	envelope := explainWith(t, d, server, map[string]any{"activation": "act_01J0000000000000000000000A"})
	if dig(envelope, "result", "cause", "code") != "mode_mismatch" || !strings.Contains(evidenceOf(envelope), "the license is of test mode") || !strings.Contains(evidenceOf(envelope), "422 mode_mismatch") {
		t.Fatalf("envelope = %v", envelope)
	}
	if next := dig(envelope, "result", "next").([]any)[0]; !strings.Contains(dig(next, "step").(string), "mk_pub_live_") {
		t.Fatalf("next = %v", next)
	}
}

func TestExplainServerStatusSuspendedFromTheLicense(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	reason := "dunning"
	d.setLicense(map[string]any{"status": "suspended", "suspensionReason": reason})
	envelope := explainWith(t, d, server, map[string]any{"license": licenseID})
	if dig(envelope, "result", "cause", "code") != "server_status.suspended" || dig(envelope, "result", "cause", "message") != "The license is suspended by the vendor" {
		t.Fatalf("cause = %v", dig(envelope, "result", "cause"))
	}
	if !strings.Contains(evidenceOf(envelope), "reason: dunning") || nextTools(envelope)[0] != "resume_license" || dig(envelope, "result", "license", "status") != "suspended" {
		t.Fatalf("envelope = %v", envelope)
	}
}

func TestExplainWithoutAFailureSaysSoAndTheCodeOfTheAppWins(t *testing.T) {
	d, _, server := signedIn(t, testKey, Options{})
	envelope := explainWith(t, d, server, map[string]any{"license": licenseID})
	if dig(envelope, "result", "cause", "code") != noFailureFound || nextTools(envelope)[0] != "list_events" {
		t.Fatalf("envelope = %v", envelope)
	}
	given := explainWith(t, d, server, map[string]any{"license": licenseID, "code": "epoch_conflict"})
	if dig(given, "result", "cause", "code") != "takeover_required" {
		t.Fatalf("given = %v", given)
	}
}

func TestExplainNeedsAnIDAndInLiveSkipsTheRequestLogs(t *testing.T) {
	d, _, server := signedIn(t, liveKey, Options{})
	session := connectClient(t, server, nil)
	_, missing := callTool(t, session, "explain_activation_failure", nil)
	if dig(missing, "error", "code") != "invalid_arguments" {
		t.Fatalf("missing = %v", missing)
	}
	_, unknown := callTool(t, session, "explain_activation_failure", map[string]any{"activation": "act_01J0000000000000000000009Z"})
	if dig(unknown, "error", "code") != "not_found" {
		t.Fatalf("unknown = %v", unknown)
	}
	envelope := explainWith(t, d, server, map[string]any{"license": licenseID})
	if d.count("GET", "/v1/dev/request-logs") != 0 || dig(envelope, "result", "cause", "code") != noFailureFound {
		t.Fatalf("envelope = %v", envelope)
	}
}
