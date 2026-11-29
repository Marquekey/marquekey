package mcp

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

var paymentLinkStatuses = []string{"open", "paid", "expired", "canceled"}
var orderStatuses = []string{"pending", "paid", "expired", "failed", "mismatch", "refunded"}

func (c *Call) listFrom(ctx context.Context, path string, name string, query url.Values, withProduct bool) (any, error) {
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	if withProduct {
		productID, err := c.productID(ctx, conn, false)
		if err != nil {
			return nil, err
		}
		setIf(query, "productId", productID)
	}
	var found page
	if err := get(ctx, conn, path, query, &found); err != nil {
		return nil, err
	}
	return found.result(name), nil
}

var listPaymentLinksSpec = Spec{
	Name:        "list_payment_links",
	Title:       "Payment links",
	Description: "Lists payment links with their quote, status and order, newest first. Changes nothing.",
	Input: mergeArgs(listArgs, mergeArgs(productArg, map[string]any{
		"customer": StringArg("Customer id."),
		"status":   EnumArg("Link status.", paymentLinkStatuses...),
	})),
	Result:     []string{"paymentLinks", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

func listPaymentLinks(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "customerId", c.Args.ID("customer"))
	setIf(query, "status", c.Args.Enum("status", "", paymentLinkStatuses...))
	return c.listFrom(ctx, "/v1/payment-links", "paymentLinks", query, true)
}

var createPaymentLinkSpec = Spec{
	Name:        "create_payment_link",
	Title:       "Create payment link",
	Description: "Creates a payment link at the amount the user gives, after they confirm it; the link is emailed to the customer, never returned." + writeSentence,
	Input: map[string]any{
		"customer":       StringArg("Required. Customer id."),
		"plan":           StringArg("Required. Plan id."),
		"term":           EnumArg("Required.", "subscription", "fixed", "perpetual"),
		"amount":         IntegerArg("Required. Smallest currency unit, 4900 is 49.00."),
		"currency":       StringArg("Three letter code."),
		"interval":       EnumArg("Interval of a subscription.", "P1M", "P3M", "P6M", "P1Y"),
		"license":        StringArg("License id to renew or change."),
		"contactEmail":   StringArg("Contact that receives the link."),
		"sendEmail":      BooleanArg("Default true."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"customer", "plan", "term", "amount"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response", "next"},
}

func createPaymentLink(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "create_payment_link"); handled {
		return result, err
	}
	customer, plan := c.Args.ID("customer"), c.Args.ID("plan")
	term := c.Args.Enum("term", "", "subscription", "fixed", "perpetual")
	amount := c.Args.Int("amount", 0)
	body := map[string]any{"customerId": customer, "planId": plan, "term": term, "amount": amount, "sendEmail": true}
	if c.Args.Has("sendEmail") {
		body["sendEmail"] = c.Args.Bool("sendEmail")
	}
	for _, name := range []string{"currency", "contactEmail"} {
		if value := c.Args.String(name); value != "" {
			body[name] = value
		}
	}
	if value := c.Args.Enum("interval", "", "P1M", "P3M", "P6M", "P1Y"); value != "" {
		body["interval"] = value
	}
	if license := c.Args.ID("license"); license != "" {
		body["licenseId"] = license
	}
	c.Args.Require("customer")
	c.Args.Require("plan")
	c.Args.Require("term")
	c.Args.Require("amount")
	if c.Args.Has("amount") && amount < 1 {
		c.Args.issues = append(c.Args.issues, Issue{Path: "amount", Message: "must be at least 1"})
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	currency, _ := body["currency"].(string)
	effects := []string{"charges " + strconv.Itoa(amount) + " " + currency + " (smallest unit) when the customer pays", "the customer can pay it until it expires; cancel_payment_link closes it"}
	if body["sendEmail"] == true {
		effects = append(effects, "emails the link to the contact of the customer")
	}
	return c.propose(ctx, conn, write{
		tool: "create_payment_link", operationID: "paymentLinks.create", method: http.MethodPost, path: "/v1/payment-links", body: body,
		resource: customer,
		summary:  "Create a " + term + " payment link of " + strconv.Itoa(amount) + " " + currency + " for customer " + customer + " and plan " + plan,
		effects:  effects,
		next: func(response map[string]any) []Next {
			link, _ := response["paymentLink"].(map[string]any)
			id, _ := link["id"].(string)
			if id == "" {
				return []Next{}
			}
			return []Next{{Tool: "list_payment_links", Arguments: map[string]any{"customer": customer}, Reason: "follow the link until the customer pays"}}
		},
	})
}

var cancelPaymentLinkSpec = Spec{
	Name:        "cancel_payment_link",
	Title:       "Cancel payment link",
	Description: "Cancels an open payment link after the user confirms; a canceled link cannot be paid or reopened." + writeSentence,
	Input: map[string]any{
		"paymentLink":    StringArg("Required. Payment link id."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required:    []string{"paymentLink"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response"},
	Destructive: true,
}

func cancelPaymentLink(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "cancel_payment_link"); handled {
		return result, err
	}
	id := c.Args.ID("paymentLink")
	conn, err := c.open(ctx, "paymentLink")
	if err != nil {
		return nil, err
	}
	return c.propose(ctx, conn, write{
		tool: "cancel_payment_link", operationID: "paymentLinks.cancel", method: http.MethodPost,
		path: escaped("/v1/payment-links/%s/cancel", id), resource: id,
		summary: "Cancel payment link " + id,
		effects: []string{"the customer can no longer pay it; a new link has to be created to sell again"},
	})
}

var searchOrdersSpec = Spec{
	Name:        "search_orders",
	Title:       "Search orders",
	Description: "Lists orders of Stripe or a payment provider by status, customer or license. Changes nothing.",
	Input: mergeArgs(listArgs, mergeArgs(productArg, map[string]any{
		"status":   EnumArg("Order status.", orderStatuses...),
		"customer": StringArg("Customer id."),
		"license":  StringArg("License id."),
	})),
	Result:     []string{"orders", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

func searchOrders(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "status", c.Args.Enum("status", "", orderStatuses...))
	setIf(query, "customerId", c.Args.ID("customer"))
	setIf(query, "licenseId", c.Args.ID("license"))
	return c.listFrom(ctx, "/v1/orders", "orders", query, true)
}

var getOrderSpec = Spec{
	Name:        "get_order",
	Title:       "Order",
	Description: "Shows an order with its status, mismatch reason, whether it can be retried, amount and license. Changes nothing.",
	Input:       map[string]any{"order": StringArg("Required. Order id, like ord_01J...")},
	Required:    []string{"order"},
	Result:      []string{"order", "next"},
	ReadOnly:    true,
	Idempotent:  true,
}

func getOrder(ctx context.Context, c *Call) (any, error) {
	id := c.Args.ID("order")
	conn, err := c.open(ctx, "order")
	if err != nil {
		return nil, err
	}
	var order map[string]any
	if err := get(ctx, conn, escaped("/v1/orders/%s", id), nil, &order); err != nil {
		return nil, err
	}
	next := []Next{}
	if order["status"] == "mismatch" || order["status"] == "failed" {
		next = append(next, Next{Tool: "explain_payment", Arguments: map[string]any{"order": id}, Reason: "see why it did not become a license"})
	}
	return map[string]any{"order": clipStrings(order), "next": next}, nil
}

var getSubscriptionSpec = Spec{
	Name:        "get_subscription",
	Title:       "Subscription",
	Description: "Shows the subscription of a license, or one by id, with status, period end and last payment error. Changes nothing.",
	Input: map[string]any{
		"license":      StringArg("License id. One of license or subscription is required."),
		"subscription": StringArg("Subscription id, like sub_01J..."),
	},
	Result:     []string{"subscription", "subscriptions"},
	ReadOnly:   true,
	Idempotent: true,
}

func getSubscription(ctx context.Context, c *Call) (any, error) {
	id, license := c.Args.ID("subscription"), c.Args.ID("license")
	if id == "" && license == "" {
		c.Args.issues = append(c.Args.issues, Issue{Path: "license", Message: "pass license or subscription"})
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	if id != "" {
		var subscription map[string]any
		if err := get(ctx, conn, escaped("/v1/subscriptions/%s", id), nil, &subscription); err != nil {
			return nil, err
		}
		return map[string]any{"subscription": clipStrings(subscription), "subscriptions": []any{}}, nil
	}
	var found page
	if err := get(ctx, conn, "/v1/subscriptions", url.Values{"licenseId": {license}, "limit": {strconv.Itoa(DefaultListSize)}}, &found); err != nil {
		return nil, err
	}
	result := found.result("subscriptions")
	result["subscription"] = nil
	if len(found.Data) > 0 {
		result["subscription"] = clipStrings(found.Data[0])
	}
	return result, nil
}

var extendTrialSpec = Spec{
	Name:        "extend_trial",
	Title:       "Extend trial",
	Description: "Extends a trial by some seconds after the user confirms." + writeSentence,
	Input: map[string]any{
		"trial":          StringArg("Required. Trial id."),
		"seconds":        IntegerArg("Required. Seconds to add."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"trial", "seconds"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response"},
}

func extendTrial(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "extend_trial"); handled {
		return result, err
	}
	id, seconds := c.Args.ID("trial"), c.Args.Int("seconds", 0)
	c.Args.Require("seconds")
	if c.Args.Has("seconds") && seconds < 1 {
		c.Args.issues = append(c.Args.issues, Issue{Path: "seconds", Message: "must be at least 1"})
	}
	conn, err := c.open(ctx, "trial")
	if err != nil {
		return nil, err
	}
	return c.propose(ctx, conn, write{
		tool: "extend_trial", operationID: "trials.extend", method: http.MethodPost, path: escaped("/v1/trials/%s/extend", id),
		body: map[string]any{"seconds": seconds}, resource: id,
		summary: "Extend trial " + id + " by " + strconv.Itoa(seconds) + " seconds",
		effects: []string{"the trial ends later by that time; its license works until then"},
	})
}

var moveTrialToSalesSpec = Spec{
	Name:        "move_trial_to_sales",
	Title:       "Move trial to sales",
	Description: "Converts a trial into a license of a plan after the user confirms." + writeSentence,
	Input: map[string]any{
		"trial":          StringArg("Required. Trial id."),
		"plan":           StringArg("Required. Plan id the license moves to."),
		"contractEndsAt": StringArg("End of the contract, RFC 3339."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"trial", "plan"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response"},
}

func moveTrialToSales(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "move_trial_to_sales"); handled {
		return result, err
	}
	id, plan, endsAt := c.Args.ID("trial"), c.Args.ID("plan"), c.Args.String("contractEndsAt")
	c.Args.Require("plan")
	conn, err := c.open(ctx, "trial")
	if err != nil {
		return nil, err
	}
	body := map[string]any{"planId": plan}
	if endsAt != "" {
		body["contractEndsAt"] = endsAt
	}
	return c.propose(ctx, conn, write{
		tool: "move_trial_to_sales", operationID: "trials.convert", method: http.MethodPost, path: escaped("/v1/trials/%s/convert", id),
		body: body, resource: id,
		summary: "Move trial " + id + " to plan " + plan,
		effects: []string{"the trial license becomes a license of that plan", "the trial no longer counts as open"},
	})
}
