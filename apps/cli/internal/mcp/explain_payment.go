package mcp

import (
	"context"
	"net/url"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

const (
	noPaymentProblem   = "no_problem_found"
	paymentEventLimit  = ExplainEventLimit
	paymentRecentItems = 5
)

var paymentEventFamilies = []string{"order.", "payment.", "payment_link.", "subscription."}

var explainPaymentSpec = Spec{
	Name:        "explain_payment",
	Title:       "Explain payment",
	Description: "Explains a payment from an order, license or customer email: mismatch, failed payments, grace and subscription, with the probable cause and next step. Changes nothing.",
	Input: map[string]any{
		"order":   StringArg("Order id. One of order, license or email is required."),
		"license": StringArg("License id."),
		"email":   StringArg("Email or name of the customer."),
	},
	Result:     []string{"cause", "evidence", "next", "orders", "subscription", "paymentLinks", "events"},
	ReadOnly:   true,
	Idempotent: true,
}

type paymentCase struct {
	call         *Call
	orders       []map[string]any
	subscription map[string]any
	links        []any
	events       []event
	license      *licenseDetail
	customerID   string
	licenseID    string
	evidence     []map[string]any
	next         []Next
}

func text(object map[string]any, key string) string {
	value, _ := object[key].(string)
	return value
}

func (p *paymentCase) add(source string, at string, fact string, detail any) {
	if len(p.evidence) >= ExplainEvidenceItems {
		return
	}
	item := map[string]any{"source": source, "fact": fact}
	if at != "" {
		item["at"] = at
	}
	if detail != nil {
		item["detail"] = map[string]any{UntrustedKey: detail}
	}
	p.evidence = append(p.evidence, item)
}

func asObjects(items []any) []map[string]any {
	found := []map[string]any{}
	for _, item := range items {
		if object, ok := item.(map[string]any); ok {
			found = append(found, object)
		}
	}
	return found
}

func (p *paymentCase) resolveCustomer(ctx context.Context, conn *auth.Connection, query string) error {
	var found page
	if err := get(ctx, conn, "/v1/customers", url.Values{"q": {query}, "limit": {"1"}}, &found); err != nil {
		return err
	}
	customers := asObjects(found.Data)
	if len(customers) == 0 {
		return &Error{Code: "not_found", Message: "no customer matches that email or name", Category: CategoryNotFound,
			Next: []Next{{Tool: "search_customers", Arguments: map[string]any{}, Reason: "find the customer"}}}
	}
	p.customerID = text(customers[0], "id")
	return nil
}

func (p *paymentCase) gather(ctx context.Context, conn *auth.Connection, orderID string, email string) error {
	if orderID != "" {
		var order map[string]any
		if err := get(ctx, conn, escaped("/v1/orders/%s", orderID), nil, &order); err != nil {
			return err
		}
		p.orders = []map[string]any{order}
		p.customerID, p.licenseID = text(order, "customerId"), firstText(p.licenseID, text(order, "licenseId"))
	}
	if email != "" {
		if err := p.resolveCustomer(ctx, conn, email); err != nil {
			return err
		}
	}
	if orderID == "" {
		query := url.Values{"limit": {strconv.Itoa(paymentRecentItems)}}
		setIf(query, "licenseId", p.licenseID)
		if p.licenseID == "" {
			setIf(query, "customerId", p.customerID)
		}
		var found page
		if err := get(ctx, conn, "/v1/orders", query, &found); err != nil {
			return err
		}
		p.orders = asObjects(found.Data)
		for _, order := range p.orders {
			p.customerID, p.licenseID = firstText(p.customerID, text(order, "customerId")), firstText(p.licenseID, text(order, "licenseId"))
		}
	}
	if p.licenseID != "" {
		var license licenseDetail
		if err := get(ctx, conn, escaped("/v1/licenses/%s", p.licenseID), nil, &license); err != nil {
			return err
		}
		p.license = &license
		p.customerID = firstText(p.customerID, license.CustomerID)
		var subscriptions page
		if err := get(ctx, conn, "/v1/subscriptions", url.Values{"licenseId": {p.licenseID}, "limit": {"1"}}, &subscriptions); err != nil {
			return err
		}
		if found := asObjects(subscriptions.Data); len(found) > 0 {
			p.subscription = found[0]
		}
	}
	if p.customerID != "" {
		var links page
		if err := get(ctx, conn, "/v1/payment-links", url.Values{"customerId": {p.customerID}, "limit": {strconv.Itoa(paymentRecentItems)}}, &links); err != nil {
			return err
		}
		p.links = links.Data
	}
	query := url.Values{"limit": {strconv.Itoa(paymentEventLimit)}}
	if p.licenseID != "" {
		query.Set("licenseId", p.licenseID)
	} else if p.customerID != "" {
		query.Set("customerId", p.customerID)
	} else {
		return nil
	}
	var found struct {
		Data []event `json:"data"`
	}
	if err := get(ctx, conn, "/v1/events", query, &found); err != nil {
		return err
	}
	for _, item := range found.Data {
		for _, family := range paymentEventFamilies {
			if strings.HasPrefix(item.Action, family) {
				p.events = append(p.events, item)
				break
			}
		}
	}
	return nil
}

func firstText(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (p *paymentCase) mismatched() map[string]any {
	for _, order := range p.orders {
		if order["status"] == "mismatch" {
			return order
		}
	}
	return nil
}

func (p *paymentCase) failedOrder() map[string]any {
	for _, order := range p.orders {
		if order["status"] == "failed" {
			return order
		}
	}
	return nil
}

func (p *paymentCase) failedPayment() bool {
	if p.subscription != nil {
		status := text(p.subscription, "status")
		if status == "past_due" || status == "unpaid" || p.subscription["lastPaymentError"] != nil {
			return true
		}
	}
	for _, item := range p.events {
		if item.Action == "payment.failed" && !p.recovered(item) {
			return true
		}
	}
	return false
}

func (p *paymentCase) recovered(failure event) bool {
	for _, order := range p.orders {
		if order["status"] == "paid" && text(order, "paidAt") > failure.At {
			return true
		}
	}
	return false
}

func (p *paymentCase) cause() string {
	switch {
	case p.mismatched() != nil:
		return "order_mismatch"
	case p.failedOrder() != nil:
		return "order_failed"
	case p.failedPayment():
		return "payment_failed"
	case p.subscription != nil && p.subscription["isSynced"] == false:
		return "subscription_not_synced"
	}
	for _, order := range p.orders {
		if order["status"] == "pending" {
			return "payment_pending"
		}
		if order["status"] == "refunded" {
			return "payment_refunded"
		}
	}
	for _, link := range asObjects(p.links) {
		if link["status"] == "open" {
			return "payment_link_open"
		}
	}
	return noPaymentProblem
}

func (p *paymentCase) explain(code string) {
	for _, order := range p.orders {
		p.add("order", text(order, "createdAt"), "order "+text(order, "id")+" is "+text(order, "status")+" for "+strconv.Itoa(int(number(order["amount"])))+" "+text(order, "currency"), nil)
	}
	if order := p.mismatched(); order != nil {
		reason := text(order, "mismatchReason")
		p.add("order", text(order, "paidAt"), "Stripe or the provider charged the customer but the terms did not validate: "+reason, nil)
		if order["isRetryable"] == true {
			p.next = append(p.next, Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "orders.retry", "params": map[string]any{"id": text(order, "id")}}, Reason: "issue the license again with what was charged"})
		} else {
			p.next = append(p.next, Next{Step: "refund or fix the charge in the payment source, then sell again with create_payment_link", For: ForUser, Reason: "this mismatch cannot be retried"})
		}
	}
	if order := p.failedOrder(); order != nil {
		p.add("order", text(order, "createdAt"), "the order failed before it became a license", nil)
		p.next = append(p.next, Next{Tool: "list_events", Arguments: map[string]any{"action": "order.*"}, Reason: "see the failure of the order"})
	}
	if subscription := p.subscription; subscription != nil {
		p.add("subscription", text(subscription, "createdAt"), "subscription "+text(subscription, "id")+" is "+text(subscription, "status")+", period ends "+text(subscription, "currentPeriodEnd"), nil)
		if subscription["lastPaymentError"] != nil {
			p.add("subscription", text(subscription, "lastPaymentFailedAt"), "the last payment failed", subscription["lastPaymentError"])
		}
		if subscription["isSynced"] == false {
			p.add("subscription", text(subscription, "syncedAt"), "the subscription is not synced with the source", nil)
			p.next = append(p.next, Next{Tool: "call_operation", Arguments: map[string]any{"operationId": "subscriptions.sync", "params": map[string]any{"id": text(subscription, "id")}}, Reason: "read it again from the payment source"})
		}
		if status := text(subscription, "status"); status == "past_due" || status == "unpaid" {
			end := "no end date"
			if p.license != nil && p.license.ContractEndsAt != nil {
				end = *p.license.ContractEndsAt
			}
			p.add("license", "", "the license keeps working while the payment is retried, until its contract ends ("+end+")", nil)
			p.next = append(p.next, Next{Step: "ask the customer to update the card in the portal; the payment source retries by itself", For: ForUser, Reason: "dunning of the subscription"})
		}
	}
	for _, link := range asObjects(p.links) {
		p.add("payment_link", text(link, "createdAt"), "payment link "+text(link, "id")+" is "+text(link, "status")+" until "+text(link, "expiresAt"), nil)
	}
	for _, item := range p.events[:min(len(p.events), 4)] {
		p.add("event", item.At, item.Action, nil)
	}
	switch code {
	case "payment_link_open":
		p.next = append(p.next, Next{Tool: "cancel_payment_link", Arguments: map[string]any{"paymentLink": "<id>"}, Reason: "if it should not be paid anymore"})
	case "payment_pending":
		p.next = append(p.next, Next{Step: "wait for the payment source to confirm; the order expires by itself if it never does", For: ForUser, Reason: "the customer has not paid"})
	case noPaymentProblem:
		p.next = append(p.next, Next{Tool: "list_events", Arguments: map[string]any{"license": p.licenseID}, Reason: "look at everything that happened to the license"})
	}
}

var paymentCauses = map[string]string{
	"order_mismatch":          "The customer paid but the order could not become a license because the charge did not match the terms",
	"order_failed":            "The order failed before a license was issued",
	"payment_failed":          "A payment of the subscription failed",
	"subscription_not_synced": "The subscription is not synced with its payment source",
	"payment_pending":         "The order is waiting for the payment",
	"payment_refunded":        "The payment was refunded",
	"payment_link_open":       "A payment link is open and unpaid",
	noPaymentProblem:          "Nothing in the orders, subscription, links or events shows a payment problem",
}

func explainPayment(ctx context.Context, c *Call) (any, error) {
	orderID, licenseID, email := c.Args.ID("order"), c.Args.ID("license"), c.Args.String("email")
	if orderID == "" && licenseID == "" && email == "" {
		c.Args.issues = append(c.Args.issues, Issue{Path: "order", Message: "pass order, license or email"})
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	p := &paymentCase{call: c, licenseID: licenseID}
	if err := p.gather(ctx, conn, orderID, email); err != nil {
		return nil, err
	}
	code := p.cause()
	p.explain(code)
	orders := []any{}
	for _, order := range p.orders {
		orders = append(orders, order)
	}
	events := []any{}
	for _, item := range p.events[:min(len(p.events), ExplainEvidenceItems)] {
		events = append(events, map[string]any{"at": item.At, "action": item.Action, "data": map[string]any{UntrustedKey: clipStrings(item.Data)}})
	}
	links := p.links
	if links == nil {
		links = []any{}
	}
	var subscription any
	if p.subscription != nil {
		subscription = clipStrings(p.subscription)
	}
	return map[string]any{
		"cause":        map[string]any{"code": code, "message": paymentCauses[code]},
		"evidence":     p.evidence,
		"next":         p.next,
		"orders":       clipStrings(orders),
		"subscription": subscription,
		"paymentLinks": clipStrings(links),
		"events":       events,
	}, nil
}

func number(value any) float64 {
	number, _ := value.(float64)
	return number
}
