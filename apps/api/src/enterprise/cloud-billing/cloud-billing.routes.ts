import { z } from "@hono/zod-openapi";
import { CLOUD_PLAN_APPLIES, CLOUD_PLAN_KINDS, CLOUD_PRICE_INTERVALS } from "@marquekey/db/cloud-plans";
import {
  deleteStripeKey,
  getBillingSettings,
  listPlanPrices,
  updateBillingSettings,
  updatePlanPrice,
} from "../../cloud-billing/cloud-billing.service.ts";
import {
  archivePlan,
  createCustomPlan,
  createPlanVersion,
  listPlanCatalog,
} from "../../cloud-plans/cloud-plans.edit.ts";
import { CustomPlanInput, PlanVersionInput } from "../../cloud-plans/cloud-plans.schemas.ts";
import { currentSession, requireOperator } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses, StatusResponse } from "../../infra/http.ts";

const Currency = z.string().regex(/^[a-z]{3}$/);

const BillingSettings = z
  .object({
    hasStripeKey: z.boolean(),
    keyFingerprint: z.string().nullable(),
    keyLast4: z.string().nullable(),
    livemode: z.boolean().nullable(),
    stripeAccountId: z.string().nullable(),
    currency: z.string(),
    webhook: z.object({
      hasEndpoint: z.boolean(),
      hasManualSigning: z.boolean(),
      endpointUrl: z.string().nullable(),
      lastEvent: z.object({ type: z.string(), receivedAt: z.string() }).nullable(),
      lastError: z.object({ message: z.string(), at: z.string() }).nullable(),
    }),
    hasPortalConfiguration: z.boolean(),
    updatedAt: z.string().nullable(),
  })
  .openapi("CloudBillingSettings");

const BillingSettingsInput = z
  .strictObject({
    stripeSecretKey: z.string().trim().min(1).max(512),
    manualWebhookSecret: z.string().trim().min(1).max(256).nullable().optional(),
    currency: Currency.optional(),
  })
  .openapi("CloudBillingSettingsInput", {
    example: { stripeSecretKey: "sk_test_51ExampleSecretKey0000000000", currency: "usd" },
  });

const PlanPrice = z
  .object({
    planId: z.string(),
    interval: z.enum(CLOUD_PRICE_INTERVALS),
    currency: z.string(),
    amount: z.number().int(),
    isActive: z.boolean(),
  })
  .openapi("CloudPlanPrice");

const PlanPriceInput = z
  .strictObject({
    interval: z.enum(CLOUD_PRICE_INTERVALS),
    currency: Currency.optional(),
    amount: z.number().int().min(0).max(99_999_999),
    isActive: z.boolean().default(true),
  })
  .openapi("CloudPlanPriceInput", { example: { interval: "month", amount: 2900, isActive: true } });

const getSettings = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/billing",
  operationId: "cloudOperatorBilling.get",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "The Stripe account that charges the vendors: only the fingerprint and the last 4 characters of the key.",
  responses: { 200: json(BillingSettings), ...problemResponses },
});

const updateSettings = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/billing",
  operationId: "cloudOperatorBilling.update",
  policy: requireOperator,
  capability: "billing.stripePanel",
  secrets: ["stripeSecretKey", "manualWebhookSecret"],
  description:
    "Saves the Stripe key (write-only): it is tested, the webhook endpoint and the Customer Portal are created and the settings are stored.",
  request: body(BillingSettingsInput),
  responses: { 200: json(BillingSettings), ...problemResponses },
});

const deleteKey = defineRoute({
  method: "delete",
  path: "/v1/cloud/operator/billing/stripe-key",
  operationId: "cloudOperatorBilling.deleteKey",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description: "Removes the Stripe key and its webhook endpoint; refused while a vendor has a live subscription.",
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const listPrices = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/billing/prices",
  operationId: "cloudOperatorBilling.listPrices",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description: "The prices of the cloud plans, in the smallest unit of their currency.",
  responses: {
    200: json(
      z
        .object({
          data: z.array(
            z.object({ planId: z.string(), planName: z.string(), kind: z.string(), prices: z.array(PlanPrice) }),
          ),
        })
        .openapi("CloudPlanPrices"),
    ),
    ...problemResponses,
  },
});

const updatePrice = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/plans/{id}/price",
  operationId: "cloudOperatorBilling.updatePrice",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "Sets the price of a plan for a billing period and currency; vendors who already pay keep the price they bought.",
  request: { params: IdParam, ...body(PlanPriceInput) },
  responses: { 200: json(PlanPrice), ...problemResponses },
});

const PlanVersion = z
  .object({
    id: z.string(),
    maxActiveLicenses: z.number().int(),
    maxProducts: z.number().int(),
    maxUsers: z.number().int(),
    maxDomains: z.number().int(),
    capabilities: z.array(z.string()),
    limits: z.record(z.string(), z.number().int()),
    quotas: z.record(z.string(), z.number().int()),
    poweredBy: z.boolean(),
    customDomains: z.boolean(),
    applies: z.enum(CLOUD_PLAN_APPLIES),
    effectiveFrom: z.string(),
    announcedAt: z.string().nullable(),
    isPending: z.boolean(),
  })
  .openapi("CloudPlanVersion");

const CatalogPlan = z
  .object({
    id: z.string(),
    planKey: z.string(),
    name: z.string(),
    kind: z.enum(CLOUD_PLAN_KINDS),
    isPublic: z.boolean(),
    isSelfService: z.boolean(),
    archivedAt: z.string().nullable(),
    vendors: z.number().int(),
    versions: z.array(PlanVersion),
  })
  .openapi("CloudCatalogPlan");

const listPlans = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/billing/plans",
  operationId: "cloudOperatorBilling.listPlans",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "Every cloud plan, archived ones included, with its versions (newest first), the vendors on it, and the capabilities and limit keys a version can use.",
  responses: {
    200: json(
      z
        .object({
          capabilities: z.array(z.string()),
          limitKeys: z.array(z.string()),
          quotaKeys: z.array(z.string()),
          noticeDays: z.number().int(),
          data: z.array(CatalogPlan),
        })
        .openapi("CloudPlanCatalog"),
    ),
    ...problemResponses,
  },
});

const createPlan = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/plans",
  operationId: "cloudOperatorBilling.createPlan",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "Creates a custom plan, not public and not self-service, with a copy of the version in force of another plan. Assign it to a vendor from the vendor page.",
  request: body(CustomPlanInput),
  responses: { 200: json(CatalogPlan), ...problemResponses },
});

const createVersion = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/plans/{id}/versions",
  operationId: "cloudOperatorBilling.createVersion",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "Creates a new version of a plan and replaces a version that has not started yet. When something goes down it applies from each vendor's first period after billing.planEdit.noticeDays and the vendors on the plan are notified; otherwise it applies right away.",
  request: { params: IdParam, ...body(PlanVersionInput) },
  responses: { 200: json(CatalogPlan), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/plans/{id}/archive",
  operationId: "cloudOperatorBilling.archivePlan",
  policy: requireOperator,
  capability: "billing.stripePanel",
  description:
    "Archives a plan: the vendors on it keep it until they change, and it is no longer offered or assignable. The Dev and internal plans cannot be archived.",
  request: { params: IdParam },
  responses: { 200: json(CatalogPlan), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(listPlans, async (c) => c.json(await listPlanCatalog(c.var.deps), 200));
  app.openapi(createPlan, async (c) =>
    c.json(await createCustomPlan(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
  app.openapi(createVersion, async (c) =>
    c.json(await createPlanVersion(c.var.deps, currentSession(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) =>
    c.json(await archivePlan(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
  app.openapi(getSettings, async (c) => c.json(await getBillingSettings(c.var.deps), 200));
  app.openapi(updateSettings, async (c) =>
    c.json(await updateBillingSettings(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
  app.openapi(deleteKey, async (c) => c.json(await deleteStripeKey(c.var.deps, currentSession(c)), 200));
  app.openapi(listPrices, async (c) => c.json(await listPlanPrices(c.var.deps), 200));
  app.openapi(updatePrice, async (c) =>
    c.json(
      await updatePlanPrice(c.var.deps, currentSession(c), { planId: c.req.valid("param").id, ...c.req.valid("json") }),
      200,
    ),
  );
}
