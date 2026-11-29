package mcp

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

var listArgs = map[string]any{
	"limit":  IntegerArg("Default 20, max 100."),
	"cursor": StringArg("nextCursor of the previous call."),
}

var productArg = map[string]any{
	"product": StringArg("Product slug or id. Default: the product of the CLI context."),
}

func get(ctx context.Context, conn *auth.Connection, path string, query url.Values, out any) error {
	return conn.Call(ctx, api.Request{Method: http.MethodGet, Path: path, Query: query}, out)
}

func escaped(format string, ids ...string) string {
	parts := make([]any, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, url.PathEscape(id))
	}
	return fmt.Sprintf(format, parts...)
}

func (c *Call) paging(query url.Values) {
	limit := ClampLimit(c.Args.Int("limit", DefaultListSize), MaxListLimit, "limit", &c.Warnings)
	query.Set("limit", strconv.Itoa(max(limit, 1)))
	if cursor := c.Args.String("cursor"); cursor != "" {
		query.Set("cursor", cursor)
	}
}

func setIf(query url.Values, name string, value string) {
	if value != "" {
		query.Set(name, value)
	}
}

type page struct {
	Data       []any   `json:"data"`
	NextCursor *string `json:"nextCursor"`
}

func (p page) result(name string) map[string]any {
	if p.Data == nil {
		p.Data = []any{}
	}
	result := map[string]any{name: clipStrings(p.Data), "nextCursor": nil}
	if p.NextCursor != nil {
		result["nextCursor"] = *p.NextCursor
	}
	return result
}

func (c *Call) productID(ctx context.Context, conn *auth.Connection, required bool) (string, error) {
	ref := c.Args.String("product")
	if ref == "" && c.Context != nil {
		ref = c.Context.Product
	}
	if ref == "" {
		if !required {
			return "", nil
		}
		return "", &Error{Code: "invalid_arguments", Message: "this needs a product: pass product, or set one in the CLI context", Category: CategoryUsage,
			Issues: []any{Issue{Path: "product", Message: "required without a product in the context"}},
			Next:   []Next{{Tool: "list_products", Arguments: map[string]any{}, Reason: "see the products"}}}
	}
	id, found, err := conn.ProductID(ctx, ref)
	if err != nil {
		return "", err
	}
	if found {
		return id, nil
	}
	return "", &Error{Code: "not_found", Message: "there is no product with the slug " + ref, Category: CategoryNotFound,
		Next: []Next{{Tool: "list_products", Arguments: map[string]any{}, Reason: "see the products"}}}
}

func (c *Call) open(ctx context.Context, required ...string) (*auth.Connection, error) {
	for _, name := range required {
		c.Args.Require(name)
	}
	if err := c.Args.Err(); err != nil {
		return nil, err
	}
	conn, err := c.Connect(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := c.Mode(ctx, conn); err != nil {
		return nil, err
	}
	return conn, nil
}

var listProductsSpec = Spec{
	Name:        "list_products",
	Title:       "Products",
	Description: "Lists the products of the vendor with slug, sale mode and modes. Changes nothing.",
	Input:       mergeArgs(listArgs, map[string]any{"archived": BooleanArg("Include archived products. Default false.")}),
	Result:      []string{"products", "nextCursor"},
	ReadOnly:    true,
	Idempotent:  true,
}

func listProducts(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	if c.Args.Bool("archived") {
		query.Set("archived", "true")
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	var found page
	if err := get(ctx, conn, "/v1/products", query, &found); err != nil {
		return nil, err
	}
	return found.result("products"), nil
}

var getCatalogSpec = Spec{
	Name:        "get_catalog",
	Title:       "Catalog",
	Description: "Shows the features, limits and plans of a product. Changes nothing.",
	Input:       productArg,
	Result:      []string{"catalog", "plans", "nextCursor"},
	ReadOnly:    true,
	Idempotent:  true,
}

func getCatalog(ctx context.Context, c *Call) (any, error) {
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	productID, err := c.productID(ctx, conn, true)
	if err != nil {
		return nil, err
	}
	var catalog any
	if err := get(ctx, conn, escaped("/v1/products/%s/catalog", productID), nil, &catalog); err != nil {
		return nil, err
	}
	var plans page
	if err := get(ctx, conn, "/v1/plans", url.Values{"productId": {productID}, "limit": {strconv.Itoa(DefaultListSize)}}, &plans); err != nil {
		return nil, err
	}
	result := plans.result("plans")
	result["catalog"] = clipStrings(catalog)
	return result, nil
}

var searchCustomersSpec = Spec{
	Name:        "search_customers",
	Title:       "Search customers",
	Description: "Searches customers by name or external reference. Changes nothing.",
	Input:       mergeArgs(listArgs, map[string]any{"query": StringArg("Text to search; empty lists them all.")}),
	Result:      []string{"customers", "nextCursor"},
	ReadOnly:    true,
	Idempotent:  true,
}

func searchCustomers(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "q", c.Args.String("query"))
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	var found page
	if err := get(ctx, conn, "/v1/customers", query, &found); err != nil {
		return nil, err
	}
	return found.result("customers"), nil
}

var getCustomerSpec = Spec{
	Name:        "get_customer",
	Title:       "Customer",
	Description: "Shows a customer with its contacts and its licenses. Changes nothing.",
	Input:       map[string]any{"customer": StringArg("Required. Customer id, like cus_01J...")},
	Required:    []string{"customer"},
	Result:      []string{"customer", "licenses", "nextCursor"},
	ReadOnly:    true,
	Idempotent:  true,
}

func getCustomer(ctx context.Context, c *Call) (any, error) {
	id := c.Args.ID("customer")
	conn, err := c.open(ctx, "customer")
	if err != nil {
		return nil, err
	}
	var customer any
	if err := get(ctx, conn, escaped("/v1/customers/%s", id), nil, &customer); err != nil {
		return nil, err
	}
	var licenses page
	if err := get(ctx, conn, "/v1/licenses", url.Values{"customerId": {id}, "limit": {strconv.Itoa(DefaultListSize)}}, &licenses); err != nil {
		return nil, err
	}
	result := licenses.result("licenses")
	result["customer"] = clipStrings(customer)
	return result, nil
}

var searchLicensesSpec = Spec{
	Name:        "search_licenses",
	Title:       "Search licenses",
	Description: "Searches licenses by product, customer, plan, status or text. Changes nothing.",
	Input: mergeArgs(listArgs, map[string]any{
		"product":            StringArg("Product slug or id. Default: the product of the CLI context, if any."),
		"customer":           StringArg("Customer id."),
		"plan":               StringArg("Plan id."),
		"status":             EnumArg("License status.", "active", "suspended", "revoked"),
		"query":              StringArg("Text to search, like a key prefix or a customer name."),
		"expiringWithinDays": IntegerArg("Only licenses whose contract ends within these days."),
		"overLimit":          BooleanArg("Only licenses over a limit."),
	}),
	Result:     []string{"licenses", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

func searchLicenses(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "customerId", c.Args.ID("customer"))
	setIf(query, "planId", c.Args.ID("plan"))
	setIf(query, "status", c.Args.Enum("status", "", "active", "suspended", "revoked"))
	setIf(query, "q", c.Args.String("query"))
	if days := c.Args.Int("expiringWithinDays", 0); days > 0 {
		query.Set("expiringWithinDays", strconv.Itoa(days))
	}
	if c.Args.Bool("overLimit") {
		query.Set("overLimit", "true")
	}
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	productID, err := c.productID(ctx, conn, false)
	if err != nil {
		return nil, err
	}
	setIf(query, "productId", productID)
	var found page
	if err := get(ctx, conn, "/v1/licenses", query, &found); err != nil {
		return nil, err
	}
	return found.result("licenses"), nil
}

var licenseArg = map[string]any{"license": StringArg("Required. License id, like lic_01J...")}

var getLicenseSpec = Spec{
	Name:        "get_license",
	Title:       "License",
	Description: "Shows a license with its effective terms and the document it would sign now, decoded; never the license key. Changes nothing.",
	Input:       licenseArg,
	Required:    []string{"license"},
	Result:      []string{"license", "document"},
	ReadOnly:    true,
	Idempotent:  true,
}

func getLicense(ctx context.Context, c *Call) (any, error) {
	id := c.Args.ID("license")
	conn, err := c.open(ctx, "license")
	if err != nil {
		return nil, err
	}
	var license any
	if err := get(ctx, conn, escaped("/v1/licenses/%s", id), nil, &license); err != nil {
		return nil, err
	}
	result := map[string]any{"license": clipStrings(license), "document": nil}
	var document any
	if err := get(ctx, conn, escaped("/v1/licenses/%s/document", id), nil, &document); err != nil {
		c.Warn("document_unavailable", "the current document cannot be shown: "+ToError(err, c.NextContext()).Message)
		return result, nil
	}
	result["document"] = clipStrings(document)
	return result, nil
}

type licenseDetail struct {
	ID               string  `json:"id"`
	ProductID        string  `json:"productId"`
	CustomerID       string  `json:"customerId"`
	PlanID           string  `json:"planId"`
	Status           string  `json:"status"`
	SuspensionReason *string `json:"suspensionReason"`
	Term             string  `json:"term"`
	ContractEndsAt   *string `json:"contractEndsAt"`
	KeyPrefix        *string `json:"keyPrefix"`
	Effective        *struct {
		MaxActivations int `json:"maxActivations"`
	} `json:"effective"`
}

func (l licenseDetail) maxActivations() int {
	if l.Effective == nil {
		return 0
	}
	return l.Effective.MaxActivations
}

type usageActivation struct {
	ActivationID string         `json:"activationId"`
	Status       string         `json:"status"`
	ReportedAt   *string        `json:"reportedAt"`
	Source       *string        `json:"source"`
	Usage        map[string]any `json:"usage"`
}

type licenseUsage struct {
	From             string            `json:"from"`
	To               string            `json:"to"`
	Current          map[string]any    `json:"current"`
	Limits           map[string]any    `json:"limits"`
	OverLimit        []any             `json:"overLimit"`
	MaxUsageObserved map[string]any    `json:"maxUsageObserved"`
	Activations      []usageActivation `json:"activations"`
}

func (u licenseUsage) active() int {
	count := 0
	for _, activation := range u.Activations {
		if activation.Status == "active" {
			count++
		}
	}
	return count
}

var listActivationsSpec = Spec{
	Name:        "list_activations",
	Title:       "Activations",
	Description: "Lists the activations of a license, newest first, with their status, host and last contact, and how many places are taken of the maximum. Changes nothing.",
	Input:       mergeArgs(mergeArgs(licenseArg, listArgs), map[string]any{"status": EnumArg("Only activations in this status.", "active", "deactivated")}),
	Required:    []string{"license"},
	Result:      []string{"activations", "nextCursor", "active", "maxActivations"},
	ReadOnly:    true,
	Idempotent:  true,
}

type activationPage struct {
	Data []struct {
		ID                string  `json:"id"`
		Status            string  `json:"status"`
		Hostname          *string `json:"hostname"`
		Version           *string `json:"version"`
		IsOffline         bool    `json:"isOffline"`
		LastSeenAt        string  `json:"lastSeenAt"`
		DocumentExpiresAt *string `json:"documentExpiresAt"`
	} `json:"data"`
	NextCursor *string `json:"nextCursor"`
}

func listActivations(ctx context.Context, c *Call) (any, error) {
	id := c.Args.ID("license")
	status := c.Args.Enum("status", "", "active", "deactivated")
	query := url.Values{"licenseId": {id}}
	setIf(query, "status", status)
	c.paging(query)
	conn, err := c.open(ctx, "license")
	if err != nil {
		return nil, err
	}
	var license licenseDetail
	if err := get(ctx, conn, escaped("/v1/licenses/%s", id), nil, &license); err != nil {
		return nil, err
	}
	var listed activationPage
	if err := get(ctx, conn, "/v1/activations", query, &listed); err != nil {
		return nil, err
	}
	activeCount, err := countActive(ctx, conn, id, license.maxActivations())
	if err != nil {
		return nil, err
	}
	activations := []any{}
	for _, activation := range listed.Data {
		activations = append(activations, map[string]any{
			"id": activation.ID, "status": activation.Status, "hostname": activation.Hostname, "version": activation.Version,
			"isOffline": activation.IsOffline, "lastSeenAt": activation.LastSeenAt, "documentExpiresAt": activation.DocumentExpiresAt,
		})
	}
	result := map[string]any{"activations": clipStrings(activations), "nextCursor": nil, "active": activeCount, "maxActivations": license.maxActivations()}
	if listed.NextCursor != nil {
		result["nextCursor"] = *listed.NextCursor
	}
	return result, nil
}

func countActive(ctx context.Context, conn *auth.Connection, licenseID string, maxActivations int) (int, error) {
	pages := maxActivations/MaxListLimit + 2
	query := url.Values{"licenseId": {licenseID}, "status": {"active"}, "limit": {strconv.Itoa(MaxListLimit)}}
	total := 0
	for range pages {
		var page activationPage
		if err := get(ctx, conn, "/v1/activations", query, &page); err != nil {
			return 0, err
		}
		total += len(page.Data)
		if page.NextCursor == nil || *page.NextCursor == "" {
			break
		}
		query.Set("cursor", *page.NextCursor)
	}
	return total, nil
}

var getUsageSpec = Spec{
	Name:        "get_usage",
	Title:       "Usage",
	Description: "Shows the last usage each instance of a license reported, its sum against the limits, overages and maxUsageObserved in a period. Changes nothing.",
	Input: mergeArgs(licenseArg, map[string]any{
		"from": StringArg("Start of the period, RFC 3339. Default: the current period."),
		"to":   StringArg("End of the period, RFC 3339."),
	}),
	Required:   []string{"license"},
	Result:     []string{"from", "to", "current", "limits", "overLimit", "maxUsageObserved", "reports"},
	ReadOnly:   true,
	Idempotent: true,
}

func getUsage(ctx context.Context, c *Call) (any, error) {
	id := c.Args.ID("license")
	query := url.Values{}
	setIf(query, "from", c.Args.String("from"))
	setIf(query, "to", c.Args.String("to"))
	conn, err := c.open(ctx, "license")
	if err != nil {
		return nil, err
	}
	var usage licenseUsage
	if err := get(ctx, conn, escaped("/v1/usage/licenses/%s", id), query, &usage); err != nil {
		return nil, err
	}
	reports := []usageActivation{}
	for _, activation := range usage.Activations {
		if activation.ReportedAt != nil {
			reports = append(reports, activation)
		}
	}
	return map[string]any{
		"from": usage.From, "to": usage.To, "current": usage.Current, "limits": usage.Limits,
		"overLimit": usage.OverLimit, "maxUsageObserved": usage.MaxUsageObserved, "reports": reports,
	}, nil
}

var listEventsSpec = Spec{
	Name:        "list_events",
	Title:       "Events",
	Description: "Lists the audit events of the vendor, newest first, by product, license, customer, action or period. Changes nothing.",
	Input: mergeArgs(listArgs, map[string]any{
		"product":  StringArg("Product slug or id. Default: the product of the CLI context, if any."),
		"license":  StringArg("License id."),
		"customer": StringArg("Customer id."),
		"action":   StringArg("An action like license.suspended, or a family like activation.*"),
		"from":     StringArg("From, RFC 3339."),
		"to":       StringArg("To, RFC 3339."),
	}),
	Result:     []string{"events", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

func listEvents(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "licenseId", c.Args.ID("license"))
	setIf(query, "customerId", c.Args.ID("customer"))
	setIf(query, "action", c.Args.String("action"))
	setIf(query, "from", c.Args.String("from"))
	setIf(query, "to", c.Args.String("to"))
	conn, err := c.open(ctx)
	if err != nil {
		return nil, err
	}
	productID, err := c.productID(ctx, conn, false)
	if err != nil {
		return nil, err
	}
	setIf(query, "productId", productID)
	var found page
	if err := get(ctx, conn, "/v1/events", query, &found); err != nil {
		return nil, err
	}
	return found.result("events"), nil
}
