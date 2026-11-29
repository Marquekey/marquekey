import { z } from "@hono/zod-openapi";
import { USAGE_PERIOD_STATUSES } from "@marquekey/db/usage";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import { EXPORT_COLUMNS, EXPORT_FORMATS, usageExport } from "./usage.export.ts";
import { usageReport } from "./usage.report.ts";

const exportRoute = defineRoute({
  method: "get",
  path: "/v1/usage/export",
  operationId: "usage.export",
  policy: requireCredential,
  description: `One row per license, meter and period of the window, in CSV or JSON Lines, to invoice usage outside Stripe. Columns: ${EXPORT_COLUMNS.join(", ")}. Periods with status ${USAGE_PERIOD_STATUSES.join(", ")} are included; estimated periods say so.`,
  request: {
    query: z.object({
      productId: idSchema().optional(),
      from: z.iso.datetime({ offset: true }).optional(),
      to: z.iso.datetime({ offset: true }).optional(),
      format: z.enum(EXPORT_FORMATS).default("csv"),
    }),
  },
  responses: { 200: { description: "The periods as CSV or JSON Lines" }, ...problemResponses },
});

const Detail = z.record(z.string(), z.unknown());

const Report = z
  .object({
    from: z.string(),
    window: z.number().int(),
    maxMonths: z.number().int(),
    months: z.array(
      z.object({
        month: z.string(),
        currency: z.string(),
        overageUnits: z.number(),
        charge: z.number().int(),
        invoicedCharge: z.number().int(),
      }),
    ),
    topLicenses: z.array(
      z.object({
        licenseId: z.string(),
        customerName: z.string().nullable(),
        productId: z.string(),
        meterKey: z.string(),
        currency: z.string(),
        overageUnits: z.number(),
        charge: z.number().int(),
      }),
    ),
    anomalies: z.array(
      z.object({
        periodId: z.string(),
        licenseId: z.string(),
        customerName: z.string().nullable(),
        meterKey: z.string(),
        kind: z.string(),
        at: z.string(),
        detail: Detail,
      }),
    ),
  })
  .openapi("UsageReport");

const reportRoute = defineRoute({
  method: "get",
  path: "/v1/usage/report",
  operationId: "usage.report",
  policy: requireCredential,
  description: "Excess by month, the licenses with the most excess and the anomalies of the periods still open.",
  request: {
    query: z.object({
      productId: idSchema().optional(),
      months: z.coerce.number().int().min(1).max(60).optional(),
    }),
  },
  responses: { 200: json(Report), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(exportRoute, async (c) => {
    const { from, to, ...query } = c.req.valid("query");
    const stream = await usageExport(c.var.deps, currentPrincipal(c), {
      ...query,
      from: from === undefined ? undefined : new Date(from),
      to: to === undefined ? undefined : new Date(to),
    });
    const isCsv = query.format === "csv";
    return c.body(stream, 200, {
      "content-type": isCsv ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="usage.${isCsv ? "csv" : "jsonl"}"`,
      "cache-control": "no-store",
    });
  });
  app.openapi(reportRoute, async (c) =>
    c.json(await usageReport(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
}
