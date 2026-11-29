package mcp

import (
	"context"
	"net/url"
)

var reportKinds = []string{"emission", "revenue", "trials"}

var getReportSpec = Spec{
	Name:        "get_report",
	Title:       "Report",
	Description: "Shows the emission, estimated revenue or trials report of a product. Changes nothing; usage of a license is in get_usage.",
	Input: mergeArgs(productArg, map[string]any{
		"kind":    EnumArg("Required. Which report.", reportKinds...),
		"period":  StringArg("UTC month as YYYY-MM for emission and trials. Default: the current month."),
		"channel": EnumArg("Only emission and revenue.", "sales", "store", "trial", "provider"),
	}),
	Required:   []string{"kind"},
	Result:     []string{"kind", "report"},
	ReadOnly:   true,
	Idempotent: true,
}

func getReport(ctx context.Context, c *Call) (any, error) {
	kind := c.Args.Enum("kind", "", reportKinds...)
	c.Args.Require("kind")
	query := url.Values{}
	if kind != "revenue" {
		setIf(query, "period", c.Args.String("period"))
	}
	if kind != "trials" {
		setIf(query, "channel", c.Args.Enum("channel", "", "sales", "store", "trial", "provider"))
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
	var report any
	if err := get(ctx, conn, "/v1/reports/"+kind, query, &report); err != nil {
		return nil, err
	}
	return map[string]any{"kind": kind, "report": clipStrings(report)}, nil
}
