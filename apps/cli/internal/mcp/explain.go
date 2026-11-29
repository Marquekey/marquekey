package mcp

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
)

const (
	serverStatusPrefix = "server_status."
	noFailureFound     = "no_failure_found"
)

type sdkError struct {
	severity string
	message  string
	nextStep string
	docURL   string
}

var apiToSDK = map[string]string{
	"epoch_conflict":    "takeover_required",
	"license_suspended": serverStatusPrefix + "suspended",
	"license_revoked":   serverStatusPrefix + "revoked",
	"license_ended":     serverStatusPrefix + "ended",
}

var explainSpec = Spec{
	Name:        "explain_activation_failure",
	Title:       "Explain activation failure",
	Description: "Explains why an instance cannot activate or refresh from the license state, the places taken, its events and the request logs of test mode, with the probable cause, the evidence and the next step. Changes nothing.",
	Input: map[string]any{
		"license":    StringArg("License id. One of license, activation or jkt is required."),
		"activation": StringArg("Activation id."),
		"jkt":        StringArg("Thumbprint of the instance key, as the SDK reports it."),
		"code":       StringArg("Error code the app saw, like instance_limit_reached, if known."),
	},
	Result:     []string{"cause", "evidence", "next", "license", "places", "events", "requestLogs"},
	ReadOnly:   true,
	Idempotent: true,
}

type event struct {
	At        string         `json:"at"`
	Mode      *string        `json:"mode"`
	ActorID   *string        `json:"actorId"`
	Action    string         `json:"action"`
	LicenseID *string        `json:"licenseId"`
	Data      map[string]any `json:"data"`
}

type requestLog struct {
	At          string  `json:"at"`
	Method      string  `json:"method"`
	Route       string  `json:"route"`
	Status      int     `json:"status"`
	Code        *string `json:"code"`
	InstanceJkt *string `json:"instanceJkt"`
}

type explanation struct {
	call       *Call
	licenseID  string
	activation string
	jkt        string
	mode       string
	license    licenseDetail
	usage      licenseUsage
	events     []event
	logs       []requestLog
	evidence   []string
	next       []Next
}

func value(pointer *string) string {
	if pointer == nil {
		return ""
	}
	return *pointer
}

func (e *explanation) eventsWhere(ctx context.Context, conn *auth.Connection, query url.Values) ([]event, error) {
	query.Set("limit", strconv.Itoa(ExplainEventLimit))
	var found struct {
		Data []event `json:"data"`
	}
	err := get(ctx, conn, "/v1/events", query, &found)
	return found.Data, err
}

func (e *explanation) findLicense(ctx context.Context, conn *auth.Connection) error {
	if e.licenseID != "" {
		return nil
	}
	query := url.Values{"action": {"activation.*"}}
	if e.jkt != "" {
		query = url.Values{"actorId": {e.jkt}}
	}
	events, err := e.eventsWhere(ctx, conn, query)
	if err != nil {
		return err
	}
	for _, item := range events {
		activation, _ := item.Data["activationId"].(string)
		if item.LicenseID != nil && (e.jkt != "" || activation == e.activation) {
			e.licenseID = *item.LicenseID
			return nil
		}
	}
	what := "activation " + e.activation
	if e.jkt != "" {
		what = "instance " + e.jkt
	}
	return &Error{Code: "not_found", Message: "no recent event names the license of " + what + "; pass license", Category: CategoryNotFound,
		Next: []Next{{Tool: "search_licenses", Arguments: map[string]any{}, Reason: "find the license"}}}
}

func (e *explanation) gather(ctx context.Context, conn *auth.Connection) error {
	if err := get(ctx, conn, escaped("/v1/licenses/%s", e.licenseID), nil, &e.license); err != nil {
		return err
	}
	if err := get(ctx, conn, escaped("/v1/usage/licenses/%s", e.licenseID), nil, &e.usage); err != nil {
		return err
	}
	events, err := e.eventsWhere(ctx, conn, url.Values{"licenseId": {e.licenseID}})
	if err != nil {
		return err
	}
	for _, item := range events {
		if strings.HasPrefix(item.Action, "activation.") || strings.HasPrefix(item.Action, "license.") {
			e.events = append(e.events, item)
		}
	}
	if e.mode == contexts.ModeLive {
		return nil
	}
	query := url.Values{"licenseId": {e.licenseID}, "limit": {strconv.Itoa(DefaultListSize)}}
	if e.jkt != "" {
		query = url.Values{"instanceJkt": {e.jkt}, "limit": {strconv.Itoa(DefaultListSize)}}
	}
	var logs struct {
		Data []requestLog `json:"data"`
	}
	if err := get(ctx, conn, "/v1/dev/request-logs", query, &logs); err != nil {
		e.call.Warn("request_logs_unavailable", "the request logs cannot be read: "+ToError(err, e.call.NextContext()).Message)
		return nil
	}
	for _, item := range logs.Data {
		if item.Status >= 400 {
			e.logs = append(e.logs, item)
		}
	}
	return nil
}

func (e *explanation) licenseMode() string {
	for _, item := range e.events {
		if item.Mode != nil {
			return *item.Mode
		}
	}
	return ""
}

func sdkCode(code string) string {
	if mapped, ok := apiToSDK[code]; ok {
		return mapped
	}
	return code
}

func (e *explanation) loggedCode() string {
	for _, item := range e.logs {
		if code := value(item.Code); code != "" {
			return sdkCode(code)
		}
	}
	return ""
}

func (e *explanation) conflicts() []event {
	found := []event{}
	for _, item := range e.events {
		if item.Action == "activation.takeover" {
			break
		}
		if item.Action == "activation.epoch_conflict" {
			found = append(found, item)
		}
	}
	return found
}

func (e *explanation) ended(now time.Time) bool {
	if e.license.ContractEndsAt == nil {
		return false
	}
	ends, err := time.Parse(time.RFC3339, *e.license.ContractEndsAt)
	return err == nil && !ends.After(now)
}

func (e *explanation) cause(given string, now time.Time) string {
	switch {
	case given != "":
		return sdkCode(given)
	case e.license.Status == "suspended":
		return serverStatusPrefix + "suspended"
	case e.license.Status == "revoked":
		return serverStatusPrefix + "revoked"
	case e.ended(now):
		return serverStatusPrefix + "ended"
	}
	if code := e.loggedCode(); code != "" {
		return code
	}
	if len(e.conflicts()) > 0 {
		return "takeover_required"
	}
	if max := e.license.maxActivations(); max > 0 && e.usage.active() >= max {
		return "instance_limit_reached"
	}
	return noFailureFound
}

func (e *explanation) add(format string, args ...any) {
	if len(e.evidence) < ExplainEvidenceItems {
		e.evidence = append(e.evidence, fmt.Sprintf(format, args...))
	}
}

func (e *explanation) explain(code string) {
	id := e.licenseID
	e.add("license %s is %s (term %s) in %s mode", id, e.license.Status, e.license.Term, e.mode)
	e.add("%d of %d places are taken by active instances", e.usage.active(), e.license.maxActivations())
	for _, item := range e.logs {
		e.add("%s %s %s answered %d %s", item.At, item.Method, item.Route, item.Status, value(item.Code))
	}
	switch code {
	case serverStatusPrefix + "suspended":
		e.add("the license was suspended (reason: %s); refresh answers serverStatus suspended", value(e.license.SuspensionReason))
		e.next = append(e.next, Next{Tool: "resume_license", Arguments: map[string]any{"license": id}, Reason: "if the suspension is over; the instances work again on their next refresh"})
	case serverStatusPrefix + "revoked":
		e.add("the license was revoked; that cannot be undone")
		e.next = append(e.next, Next{Tool: "create_license", Arguments: map[string]any{"customer": e.license.CustomerID, "plan": e.license.PlanID}, Reason: "a new license for the customer, if they should keep using the product"})
	case serverStatusPrefix + "ended":
		e.add("the contract ended at %s", value(e.license.ContractEndsAt))
		e.next = append(e.next, Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "licenses.update", "params": map[string]any{"id": id}, "body": map[string]any{"contractEndsAt": "<new end>"}}, Reason: "extend the contract"})
	case "instance_limit_reached":
		for _, activation := range e.usage.Activations {
			if activation.Status == "active" {
				e.add("activation %s is active, last usage report %s", activation.ActivationID, value(activation.ReportedAt))
			}
		}
		e.next = append(e.next,
			Next{Tool: "list_activations", Arguments: map[string]any{"license": id, "status": "active"}, Reason: "find an instance that is no longer used"},
			Next{Tool: "deactivate_activation", Arguments: map[string]any{"activation": "<id>"}, Reason: "free its place"},
			Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "licenses.update", "params": map[string]any{"id": id}, "body": map[string]any{"overrides": map[string]any{"maxActivations": e.license.maxActivations() + 1}}}, Reason: "or allow more activations"})
	case "takeover_required":
		for _, item := range e.conflicts() {
			e.add("%s another copy of activation %v reported epoch %v", item.At, item.Data["activationId"], item.Data["epoch"])
		}
		e.next = append(e.next, Next{Step: "confirm the takeover in the license screen of the app, or call license.confirmTakeover() on the instance that should keep the place", For: ForUser, Reason: "a restored backup or a copied machine runs the same instance"})
	case "mode_mismatch":
		if mode := e.licenseMode(); mode != "" {
			e.add("the license is of %s mode; its key works only with the %s public key", mode, mode)
		}
		e.next = append(e.next, Next{Step: "use mk_lic_test_ keys with mk_pub_test_ public keys and mk_lic_live_ keys with mk_pub_live_ ones", For: ForUser, Reason: "the key and the public key of the app are of different modes"})
	case noFailureFound:
		e.next = append(e.next, Next{Tool: "list_events", Arguments: map[string]any{"license": id}, Reason: "look at everything that happened to the license"})
	}
}

func causeOf(code string, max int) map[string]any {
	cause := map[string]any{"code": code}
	if code == noFailureFound {
		cause["message"] = "nothing in the license, its places, its events or the request logs explains a failure"
		return cause
	}
	entry, ok := sdkErrors[code]
	if !ok {
		cause["message"] = "the server answered " + code + "; see the request logs in the evidence"
		return cause
	}
	render := strings.NewReplacer("{n}", strconv.Itoa(max))
	cause["severity"], cause["message"], cause["nextStep"], cause["docUrl"] = entry.severity, render.Replace(entry.message), render.Replace(entry.nextStep), entry.docURL
	return cause
}

func compactEvents(events []event) []map[string]any {
	compact := []map[string]any{}
	for _, item := range events[:min(len(events), ExplainEvidenceItems)] {
		compact = append(compact, map[string]any{"at": item.At, "action": item.Action, "data": map[string]any{UntrustedKey: clipStrings(item.Data)}})
	}
	return compact
}

func explainActivationFailure(ctx context.Context, c *Call) (any, error) {
	e := &explanation{call: c, licenseID: c.Args.ID("license"), activation: c.Args.ID("activation"), jkt: c.Args.ID("jkt")}
	given := c.Args.String("code")
	if e.licenseID == "" && e.activation == "" && e.jkt == "" {
		c.Args.issues = append(c.Args.issues, Issue{Path: "license", Message: "pass license, activation or jkt"})
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	e.mode = c.mode
	if err := e.findLicense(ctx, conn); err != nil {
		return nil, err
	}
	if err := e.gather(ctx, conn); err != nil {
		return nil, err
	}
	code := e.cause(given, c.Server.Now())
	e.explain(code)
	if e.logs == nil {
		e.logs = []requestLog{}
	}
	return map[string]any{
		"cause":    causeOf(code, e.license.maxActivations()),
		"evidence": e.evidence,
		"next":     e.next,
		"license": map[string]any{
			"id": e.license.ID, "status": e.license.Status, "suspensionReason": e.license.SuspensionReason, "term": e.license.Term,
			"contractEndsAt": e.license.ContractEndsAt, "customerId": e.license.CustomerID, "planId": e.license.PlanID, "mode": e.licenseMode(),
		},
		"places":      map[string]any{"active": e.usage.active(), "max": e.license.maxActivations()},
		"events":      compactEvents(e.events),
		"requestLogs": e.logs[:min(len(e.logs), ExplainEvidenceItems)],
	}, nil
}
