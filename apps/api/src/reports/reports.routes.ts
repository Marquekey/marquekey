import { z } from "@hono/zod-openapi";
import { LICENSE_CHANNELS } from "@marquekey/db/license-commercial";
import { TRIAL_SOURCES } from "@marquekey/db/trials";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import { emissionReport } from "./reports.emission.ts";
import { PERIOD_PATTERN } from "./reports.period.ts";
import { revenueReport } from "./reports.revenue.ts";
import { signedEmissionReport } from "./reports.signed.ts";
import { trialsReport } from "./reports.trials.ts";

const Period = z.string().regex(PERIOD_PATTERN).optional().openapi({
  description: "UTC month as YYYY-MM; the current month when omitted.",
  example: "2026-10",
});
const Channel = z.enum(LICENSE_CHANNELS);
const Count = z.number().int();

const EmissionReport = z
  .object({
    period: z.string(),
    mode: z.string(),
    generatedAt: z.string(),
    totals: z.object({
      active: Count,
      suspended: Count,
      created: Count,
      paid: Count,
      activations: Count,
    }),
    byPlan: z.array(
      z.object({
        productId: z.string(),
        planId: z.string(),
        planName: z.string(),
        channel: Channel,
        active: Count,
        suspended: Count,
        created: Count,
        paid: Count,
      }),
    ),
    activations: z.array(z.object({ productId: z.string(), count: Count })),
    maxUsageObserved: z.array(z.object({ productId: z.string(), limit: z.string(), maxObserved: z.number() })),
  })
  .openapi("EmissionReport");

const Money = z.object({ licenses: Count, arr: z.number().int(), mrr: z.number().int(), currency: z.string() });

const RevenueReport = z
  .object({
    mode: z.string(),
    generatedAt: z.string(),
    estimate: z.literal(true),
    totals: z.array(Money),
    rows: z.array(Money.extend({ productId: z.string(), channel: Channel })),
    failedPayments: Count,
    renewalsThisMonth: Count,
  })
  .openapi("RevenueReport");

const TrialCounts = {
  started: Count,
  claimed: Count,
  extended: Count,
  converted: Count,
  cohortConverted: Count,
  expired: Count,
  active: Count,
  conversionRate: z.number().nullable(),
};

const TrialsReport = z
  .object({
    period: z.string(),
    mode: z.string(),
    generatedAt: z.string(),
    totals: z.object(TrialCounts),
    rows: z.array(z.object({ productId: z.string(), source: z.enum(TRIAL_SOURCES), ...TrialCounts })),
  })
  .openapi("TrialsReport");

const emission = defineRoute({
  method: "get",
  path: "/v1/reports/emission",
  operationId: "reports.emission",
  policy: requireCredential,
  description:
    "Licenses by product, plan and channel in the mode of the credential: active, suspended, created in the month and paid, plus active activations and the highest usage seen per limit. Not signed.",
  request: {
    query: z.object({ period: Period, productId: idSchema().optional(), channel: Channel.optional() }),
  },
  responses: { 200: json(EmissionReport), ...problemResponses },
});

const SignedEmissionReport = z
  .object({
    bundle: z.string(),
    resellerId: z.string(),
    period: z.string(),
    kid: z.string(),
  })
  .openapi("SignedEmissionReport", {
    description: "bundle is the certificate of the issuer and the emission-report+jwt, for the vendor to verify",
  });

const emissionSigned = defineRoute({
  method: "get",
  path: "/v1/reports/emission/signed",
  operationId: "reports.emissionSigned",
  policy: requireCredential,
  description:
    "The emission report of a closed month for one product, signed by the issuer of this reseller, without customer data. Needs an issuer whose certificate carries report.sign and, on the own server of a reseller, the exchange with the vendor.",
  request: {
    query: z.object({
      period: z.string().regex(PERIOD_PATTERN).openapi({ description: "Closed UTC month", example: "2025-12" }),
      productId: idSchema(),
    }),
  },
  responses: { 200: json(SignedEmissionReport), ...problemResponses },
});

const revenue = defineRoute({
  method: "get",
  path: "/v1/reports/revenue",
  operationId: "reports.revenue",
  policy: requireCredential,
  description:
    "Estimated MRR and ARR by product and channel from the commercial terms of paid, active licenses with a live subscription for the store channel. An estimate: Stripe is the source of truth.",
  request: { query: z.object({ productId: idSchema().optional(), channel: Channel.optional() }) },
  responses: { 200: json(RevenueReport), ...problemResponses },
});

const trials = defineRoute({
  method: "get",
  path: "/v1/reports/trials",
  operationId: "reports.trials",
  policy: requireCredential,
  description:
    "Trials started, claimed, extended, converted and expired in the month by product and source, with the conversion rate of the trials started in the month.",
  request: { query: z.object({ period: Period, productId: idSchema().optional() }) },
  responses: { 200: json(TrialsReport), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(emission, async (c) =>
    c.json(await emissionReport(c.var.deps, currentPrincipal(c), c.req.valid("query"), "read"), 200),
  );
  app.openapi(emissionSigned, async (c) =>
    c.json(await signedEmissionReport(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(revenue, async (c) =>
    c.json(await revenueReport(c.var.deps, currentPrincipal(c), c.req.valid("query"), "read"), 200),
  );
  app.openapi(trials, async (c) =>
    c.json(await trialsReport(c.var.deps, currentPrincipal(c), c.req.valid("query"), "read"), 200),
  );
}
