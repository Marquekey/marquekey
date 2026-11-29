import { z } from "@hono/zod-openapi";
import { ACTIVATION_STATUSES } from "@marquekey/contracts/enums";
import { USAGE_PERIOD_STATUSES, USAGE_SOURCES } from "@marquekey/db/usage";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { licenseUsage, listPeriods, periodBreakdown } from "./usage.read.ts";
import { UsagePeriod } from "./usage.schemas.ts";

const Counters = z.record(z.string(), z.number().int().nonnegative());

const LicenseUsage = z
  .object({
    from: z.string(),
    to: z.string(),
    current: Counters,
    limits: Counters,
    overLimit: z.array(z.object({ limit: z.string(), used: z.number(), max: z.number() })),
    maxUsageObserved: Counters,
    activations: z.array(
      z.object({
        activationId: z.string(),
        status: z.enum(ACTIVATION_STATUSES),
        reportedAt: z.string().nullable(),
        source: z.enum(USAGE_SOURCES).nullable(),
        usage: Counters,
      }),
    ),
  })
  .openapi("LicenseUsage");

const read = defineRoute({
  method: "get",
  path: "/v1/usage/licenses/{id}",
  operationId: "usage.license",
  policy: requireCredential,
  request: {
    params: IdParam,
    query: z.object({
      from: z.iso.datetime({ offset: true }).optional(),
      to: z.iso.datetime({ offset: true }).optional(),
    }),
  },
  responses: { 200: json(LicenseUsage), ...problemResponses },
});

const periods = defineRoute({
  method: "get",
  path: "/v1/usage/periods",
  operationId: "usage.periods",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      license: idSchema().optional(),
      meter: idSchema().optional(),
      status: z.enum(USAGE_PERIOD_STATUSES).optional(),
    }),
  },
  responses: { 200: json(page(UsagePeriod)), ...problemResponses },
});

const Breakdown = z
  .object({
    periodId: z.string(),
    meterKey: z.string(),
    activations: z.array(
      z.object({
        activationId: z.string(),
        hostname: z.string().nullable(),
        peak: z.number(),
        daily: z.record(z.string(), z.number()),
      }),
    ),
    totalActivations: z.number().int(),
    lateReports: z.number().int(),
  })
  .openapi("UsageBreakdown");

const breakdown = defineRoute({
  method: "get",
  path: "/v1/usage/periods/{id}/breakdown",
  operationId: "usage.breakdown",
  policy: requireCredential,
  description:
    "The daily peak each activation reported for the meter in the period, the ones with the highest peak first, and how many reports arrived after the period closed.",
  request: { params: IdParam },
  responses: { 200: json(Breakdown), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(periods, async (c) => {
    const { license, meter, status, ...paging } = c.req.valid("query");
    return c.json(
      await listPeriods(c.var.deps, currentPrincipal(c), {
        ...paging,
        licenseId: license,
        meterId: meter,
        status,
      }),
      200,
    );
  });
  app.openapi(breakdown, async (c) =>
    c.json(await periodBreakdown(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(read, async (c) => {
    const { from, to } = c.req.valid("query");
    return c.json(
      await licenseUsage(c.var.deps, currentPrincipal(c), c.req.valid("param").id, {
        from: from === undefined ? undefined : new Date(from),
        to: to === undefined ? undefined : new Date(to),
      }),
      200,
    );
  });
}
