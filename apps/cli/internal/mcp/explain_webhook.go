package mcp

import (
	"context"
	"net/url"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

const (
	maxWebhookScan     = 20
	deliveriesPageSize = 50
)

var explainWebhookSpec = Spec{
	Name:        "explain_webhook_delivery",
	Title:       "Explain webhook delivery",
	Description: "Explains why a webhook delivery failed (blocked address, timeout, bad response, rejected signature) with the probable cause and next step. Changes nothing.",
	Input: map[string]any{
		"webhook":  StringArg("Webhook id. With only a webhook, its latest failed delivery is explained."),
		"delivery": StringArg("Delivery id. Without a webhook, the webhooks of the vendor are searched."),
	},
	Result:     []string{"cause", "evidence", "next", "webhook", "delivery", "recentDeliveries"},
	ReadOnly:   true,
	Idempotent: true,
}

func deliveriesOf(ctx context.Context, conn *auth.Connection, webhook string) ([]map[string]any, error) {
	var found page
	if err := get(ctx, conn, escaped("/v1/webhooks/%s/deliveries", webhook), url.Values{"limit": {strconv.Itoa(deliveriesPageSize)}}, &found); err != nil {
		return nil, err
	}
	return asObjects(found.Data), nil
}

func findDelivery(deliveries []map[string]any, id string) map[string]any {
	for _, delivery := range deliveries {
		if id != "" && text(delivery, "id") == id {
			return delivery
		}
		if id == "" && text(delivery, "status") != "delivered" {
			return delivery
		}
	}
	return nil
}

func (c *Call) searchDelivery(ctx context.Context, conn *auth.Connection, id string) (string, []map[string]any, error) {
	var hooks page
	if err := get(ctx, conn, "/v1/webhooks", url.Values{"limit": {strconv.Itoa(maxWebhookScan)}}, &hooks); err != nil {
		return "", nil, err
	}
	for _, hook := range asObjects(hooks.Data) {
		deliveries, err := deliveriesOf(ctx, conn, text(hook, "id"))
		if err != nil {
			return "", nil, err
		}
		if findDelivery(deliveries, id) != nil {
			return text(hook, "id"), deliveries, nil
		}
	}
	return "", nil, &Error{Code: "not_found", Message: "no recent delivery of the first " + strconv.Itoa(maxWebhookScan) + " webhooks has that id; pass webhook", Category: CategoryNotFound,
		Next: []Next{{Tool: "call_operation", Arguments: map[string]any{"operationId": "webhooks.list"}, Reason: "find the webhook"}}}
}

var deliveryCauses = map[string]string{
	"address_not_allowed": "The target of the webhook resolves to an address Marquekey does not call (private, loopback or not https)",
	"unreachable":         "The target did not answer in time or the connection failed",
	"invalid_response":    "The target answered something Marquekey could not read",
	"secret_unavailable":  "The signing secret of the webhook cannot be opened",
	"webhook_disabled":    "The webhook is disabled",
	"event_missing":       "The event of the delivery no longer exists",
	"internal_error":      "Marquekey failed while sending the delivery",
	"signature_rejected":  "The target answered with an authentication error, which usually means it rejected the signature",
	"endpoint_not_found":  "The target answered 404: the path of the webhook URL does not exist",
	"rate_limited":        "The target answered 429 and is limiting the deliveries",
	"target_error":        "The target answered with a server error",
	"target_rejected":     "The target answered with an error status",
	"delivered":           "The delivery arrived",
	"pending":             "The delivery has not been attempted or is waiting for its next attempt",
}

func deliveryCause(delivery map[string]any) string {
	status, failure := text(delivery, "status"), text(delivery, "lastError")
	code := int(number(delivery["lastResponseCode"]))
	switch {
	case status == "delivered":
		return "delivered"
	case failure == "http_status":
		switch {
		case code == 401 || code == 403 || code == 400:
			return "signature_rejected"
		case code == 404:
			return "endpoint_not_found"
		case code == 429:
			return "rate_limited"
		case code >= 500:
			return "target_error"
		}
		return "target_rejected"
	case failure != "":
		return failure
	}
	return "pending"
}

func explainWebhookDelivery(ctx context.Context, c *Call) (any, error) {
	hookID, deliveryID := c.Args.ID("webhook"), c.Args.ID("delivery")
	if hookID == "" && deliveryID == "" {
		c.Args.issues = append(c.Args.issues, Issue{Path: "webhook", Message: "pass webhook or delivery"})
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	var deliveries []map[string]any
	if hookID == "" {
		if hookID, deliveries, err = c.searchDelivery(ctx, conn, deliveryID); err != nil {
			return nil, err
		}
	} else if deliveries, err = deliveriesOf(ctx, conn, hookID); err != nil {
		return nil, err
	}
	var hook map[string]any
	if err := get(ctx, conn, escaped("/v1/webhooks/%s", hookID), nil, &hook); err != nil {
		return nil, err
	}
	delivery := findDelivery(deliveries, deliveryID)
	if delivery == nil {
		return nil, &Error{Code: "not_found", Message: "the webhook has no such delivery among its latest " + strconv.Itoa(deliveriesPageSize) + " and none that failed", Category: CategoryNotFound}
	}
	code := deliveryCause(delivery)
	id := text(delivery, "id")
	evidence := []map[string]any{
		{"source": "delivery", "fact": "delivery " + id + " of " + text(delivery, "eventAction") + " is " + text(delivery, "status") + " after " + strconv.Itoa(int(number(delivery["attempts"]))) + " attempts"},
	}
	if delivery["lastResponseCode"] != nil {
		evidence = append(evidence, map[string]any{"source": "delivery", "fact": "the last answer of the target was " + strconv.Itoa(int(number(delivery["lastResponseCode"])))})
	}
	if failure := text(delivery, "lastError"); failure != "" {
		evidence = append(evidence, map[string]any{"source": "delivery", "fact": "the last failure was " + failure})
	}
	if next := text(delivery, "nextAttemptAt"); next != "" {
		evidence = append(evidence, map[string]any{"source": "delivery", "at": next, "fact": "the next attempt is scheduled"})
	}
	if hook["active"] == false {
		evidence = append(evidence, map[string]any{"source": "webhook", "fact": "the webhook is disabled"})
	}
	if until := text(hook, "dualSigningUntil"); until != "" {
		evidence = append(evidence, map[string]any{"source": "webhook", "at": until, "fact": "the secret was rotated and both signatures are sent until then"})
	}
	if events, ok := hook["events"].([]any); ok && delivery["eventAction"] != nil && !listens(events, text(delivery, "eventAction")) {
		evidence = append(evidence, map[string]any{"source": "webhook", "fact": "the webhook does not list the event of this delivery"})
	}
	evidence = append(evidence, map[string]any{"source": "webhook", "fact": "the target is", "detail": map[string]any{UntrustedKey: hook["url"]}})
	next := []Next{}
	switch code {
	case "address_not_allowed":
		next = append(next, Next{Step: "use a public https URL; private targets are allowed only when the instance allows them", For: ForUser, Reason: "the address is blocked"})
	case "signature_rejected":
		next = append(next, Next{Step: "verify the marquekey-signature header with the secret of the webhook and its timestamp; after a rotation use the new secret", For: ForUser, Reason: "the receiver rejects the request"})
	case "unreachable", "target_error", "rate_limited", "invalid_response":
		next = append(next, Next{Step: "check that the target is up and answers 2xx within the timeout", For: ForUser, Reason: "the failure is on the side of the target"})
	case "endpoint_not_found":
		next = append(next, Next{Step: "fix the path of the webhook URL", For: ForUser, Reason: "the target has no such route"})
	case "webhook_disabled":
		next = append(next, Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "webhooks.update", "params": map[string]any{"id": hookID}, "body": map[string]any{"active": true}}, Reason: "enable it"})
	}
	if code != "delivered" && code != "pending" {
		next = append(next, Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "webhooks.retryDelivery", "params": map[string]any{"id": id}}, Reason: "send it again once the cause is fixed"})
	}
	recent := []any{}
	for _, item := range deliveries[:min(len(deliveries), paymentRecentItems)] {
		recent = append(recent, map[string]any{"id": text(item, "id"), "eventAction": item["eventAction"], "status": text(item, "status"), "lastResponseCode": item["lastResponseCode"]})
	}
	return map[string]any{
		"cause":            map[string]any{"code": code, "message": deliveryCauses[code]},
		"evidence":         evidence,
		"next":             next,
		"webhook":          map[string]any{"id": hookID, "active": hook["active"], "mode": hook["mode"], "host": hostOf(hook["url"])},
		"delivery":         clipStrings(delivery),
		"recentDeliveries": recent,
	}, nil
}

func listens(events []any, action string) bool {
	for _, item := range events {
		pattern, _ := item.(string)
		if pattern == action || pattern == "*" || (strings.HasSuffix(pattern, ".*") && strings.HasPrefix(action, strings.TrimSuffix(pattern, "*"))) {
			return true
		}
	}
	return false
}

func hostOf(value any) string {
	text, _ := value.(string)
	parsed, err := url.Parse(text)
	if err != nil {
		return ""
	}
	return parsed.Host
}
