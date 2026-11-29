import { z } from "@hono/zod-openapi";
import { cloudPlansV1Schema } from "@marquekey/contracts/public";
import { OPERATOR_COST_COMPONENTS } from "@marquekey/db/cloud-usage";
import { currentSession, PUBLIC, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { getCostConsole, listPublicPlans, saveCostSnapshots } from "./cloud-costs.service.ts";

const publicPlans = defineRoute({
  method: "get",
  path: "/v1/cloud/public/plans",
  operationId: "cloudCosts.listPublicPlans",
  policy: PUBLIC,
  description:
    "The public plans of the cloud with their limits and prices, as the pricing page shows them. Only on the cloud profile.",
  responses: {
    200: json(cloudPlansV1Schema),
    ...problemResponses,
  },
});

const Components = z.object({
  compute: z.number(),
  postgres: z.number(),
  egress: z.number(),
  email: z.number(),
  tls: z.number(),
});

const CostConsole = z
  .object({
    report: z.object({
      generatedAt: z.string(),
      assumptionsAsOf: z.string(),
      referenceLicenses: z.number().int(),
      costPerThousandCents: Components,
      totalPerThousandCents: z.number(),
      scales: z.array(
        z.object({
          licenses: z.number().int(),
          isMeasured: z.boolean(),
          estimatedFrom: z.number().int().nullable(),
        }),
      ),
    }),
    minMultiple: z.number(),
    plans: z.array(
      z.object({
        planKey: z.string(),
        name: z.string(),
        maxActiveLicenses: z.number().int(),
        priceCents: z.number().nullable(),
        infrastructureCents: z.number(),
        stripeFeeCents: z.number(),
        totalCostCents: z.number(),
        multiple: z.number().nullable(),
        meetsRule: z.boolean().nullable(),
      }),
    ),
    real: z.object({
      snapshots: z.array(
        z.object({
          day: z.string(),
          component: z.string(),
          amountCents: z.number().int(),
          units: z.record(z.string(), z.number()),
          source: z.string(),
        }),
      ),
      centsPerThousandPerMonth: z.number().nullable(),
      days: z.number().int(),
    }),
  })
  .openapi("OperatorCostConsole");

const SnapshotInput = z
  .strictObject({
    day: z.iso.date(),
    entries: z
      .array(
        z.strictObject({
          component: z.enum(OPERATOR_COST_COMPONENTS),
          amountCents: z.number().int().min(0).max(1_000_000_000_000),
          units: z.record(z.string().min(1).max(60), z.number()).default({}),
          source: z.string().trim().min(1).max(200),
        }),
      )
      .min(1)
      .max(OPERATOR_COST_COMPONENTS.length),
  })
  .openapi("OperatorCostSnapshotsInput", {
    example: {
      day: "2026-11-02",
      entries: [{ component: "compute", amountCents: 4200, units: {}, source: "invoice" }],
    },
  });

const getConsole = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/costs",
  operationId: "cloudCosts.getConsole",
  policy: requireOperator,
  description:
    "The measured cost per 1,000 active licenses, the margin of each plan against the 5x rule and the real daily costs loaded by the operator.",
  responses: { 200: json(CostConsole), ...problemResponses },
});

const saveSnapshots = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/costs/snapshots",
  operationId: "cloudCosts.saveSnapshots",
  policy: requireOperator,
  description: "Loads or replaces the real cost of a day by component. Recorded as an operator action.",
  request: body(SnapshotInput),
  responses: { 200: json(CostConsole), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(publicPlans, async (c) => c.json(await listPublicPlans(c.var.deps), 200));
  app.openapi(getConsole, async (c) => c.json(await getCostConsole(c.var.deps), 200));
  app.openapi(saveSnapshots, async (c) =>
    c.json(await saveCostSnapshots(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
}
