import { z } from "@hono/zod-openapi";
import { currentSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  assignConsolePlan,
  getConsoleVendor,
  listConsoleEvents,
  listConsolePlans,
  listConsoleVendors,
  listPaidLiveVendors,
  PaidVendorsSchema,
  resetConsoleSecondFactor,
  rotateConsoleKey,
} from "./cloud-operator.service.ts";
import { getTurnstile, removeTurnstile, saveTurnstile } from "./cloud-operator.turnstile.ts";

const Subscription = z.object({
  status: z.string(),
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  customerUrl: z.string(),
  subscriptionUrl: z.string().nullable(),
});

const VendorSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.string(),
    createdAt: z.string(),
    plan: z.object({ planKey: z.string(), name: z.string(), kind: z.string() }).nullable(),
    activeLicenses: z.number().int(),
    suspension: z.string().nullable(),
    subscription: Subscription.nullable(),
  })
  .openapi("OperatorVendorSummary");

const Limits = z.object({
  activeLicenses: z.number().int(),
  products: z.number().int(),
  users: z.number().int(),
  domains: z.number().int(),
});

const VendorDetail = VendorSummary.extend({
  assignedBy: z.string().nullable(),
  overLimitSince: z.string().nullable(),
  usage: Limits,
  owners: z.array(z.object({ userId: z.string(), email: z.string(), name: z.string() })),
  members: z.array(
    z.object({ userId: z.string(), email: z.string(), role: z.string(), isInstanceOperator: z.boolean() }),
  ),
  keys: z.array(z.object({ version: z.number().int(), status: z.string(), createdAt: z.string() })),
  planChanges: z.array(
    z.object({
      id: z.string(),
      fromPlanId: z.string().nullable(),
      toPlanId: z.string(),
      reason: z.string(),
      actor: z.string(),
      at: z.string(),
    }),
  ),
  suspensionDetail: z
    .object({ reason: z.string(), note: z.string().nullable(), blockInstances: z.boolean(), at: z.string() })
    .nullable(),
  openSupportAccessId: z.string().nullable(),
}).openapi("OperatorVendorDetail");

const ListQuery = PageQuery.extend({ q: z.string().trim().min(1).max(100).optional() });

const PlanAssignment = z
  .strictObject({ planKey: z.string().min(1).max(40) })
  .openapi("OperatorPlanAssignment", { example: { planKey: "enterprise-acme" } });

const SecondFactorParams = z.object({
  id: idSchema(),
  userId: z.string().min(1).max(64).openapi({ example: "usr_01JB7P9K2AQ3XWZ4Y5V6T7S8R1" }),
});

const list = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/vendors",
  operationId: "cloudOperator.listVendors",
  policy: requireOperator,
  description:
    "The vendors of the cloud with their plan, active licenses, state and subscription (with a link to Stripe), newest first.",
  request: { query: ListQuery },
  responses: { 200: json(page(VendorSummary)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/vendors/{id}",
  operationId: "cloudOperator.getVendor",
  policy: requireOperator,
  description: "One vendor with its usage, owners, members, data keys, plan changes and suspension.",
  request: { params: IdParam },
  responses: { 200: json(VendorDetail), ...problemResponses },
});

const plans = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/plans",
  operationId: "cloudOperator.listPlans",
  policy: requireOperator,
  description: "The plans that can be assigned to a vendor.",
  responses: {
    200: json(
      z
        .object({
          data: z.array(z.object({ id: z.string(), planKey: z.string(), name: z.string(), kind: z.string() })),
        })
        .openapi("OperatorPlans"),
    ),
    ...problemResponses,
  },
});

const paidVendors = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/paid-vendors",
  operationId: "cloudOperator.listPaidVendors",
  policy: requireOperator,
  description:
    "The vendors with at least one paid license in live mode, with the date of the first one. No amounts and no customer data.",
  responses: {
    200: json(PaidVendorsSchema),
    ...problemResponses,
  },
});

const events = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/vendors/{id}/events",
  operationId: "cloudOperator.listVendorEvents",
  policy: requireOperator,
  description:
    "The billing alerts (double checkout, refunds, disputes), operator actions and support access events of a vendor.",
  request: { params: IdParam, query: PageQuery },
  responses: {
    200: json(
      page(
        z
          .object({
            id: z.string(),
            at: z.string(),
            action: z.string(),
            actorType: z.string(),
            actorId: z.string().nullable(),
            data: z.record(z.string(), z.unknown()),
          })
          .openapi("OperatorEvent"),
      ),
    ),
    ...problemResponses,
  },
});

const assignPlan = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/vendors/{id}/plan",
  operationId: "cloudOperator.assignPlan",
  policy: requireOperator,
  description:
    "Assigns a plan to a vendor. A paying vendor only takes a custom or internal plan. Recorded as an operator action and the owners are told.",
  request: { params: IdParam, ...body(PlanAssignment) },
  responses: { 200: json(VendorDetail), ...problemResponses },
});

const rotateKey = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/vendors/{id}/key-rotation",
  operationId: "cloudOperator.rotateKey",
  policy: requireOperator,
  description: "Starts the rotation of the data key of a vendor now instead of waiting for its schedule.",
  request: { params: IdParam },
  responses: {
    200: json(
      z.object({ retiringVersion: z.number().int(), version: z.number().int() }).openapi("OperatorKeyRotation"),
    ),
    ...problemResponses,
  },
});

const resetSecondFactor = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/vendors/{id}/users/{userId}/second-factor-reset",
  operationId: "cloudOperator.resetSecondFactor",
  policy: requireOperator,
  description:
    "On request of the user, removes the second factor of a member of the vendor and closes its sessions. The owners are told.",
  request: { params: SecondFactorParams },
  responses: {
    200: json(
      z
        .object({
          email: z.string(),
          removedTotp: z.boolean(),
          removedPasskeys: z.number().int(),
          sessionsRevoked: z.number().int(),
        })
        .openapi("OperatorSecondFactorReset"),
    ),
    ...problemResponses,
  },
});

const Turnstile = z.object({ siteKey: z.string().nullable(), isConfigured: z.boolean() }).openapi("OperatorTurnstile");

const TurnstileInput = z
  .strictObject({ siteKey: z.string().trim().min(1).max(200), secret: z.string().trim().min(1).max(500) })
  .openapi("OperatorTurnstileInput", { example: { siteKey: "0x4AAAAAAAexample", secret: "0x4AAAAAAAsecretexample" } });

const getTurnstileRoute = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/turnstile",
  operationId: "cloudOperator.getTurnstile",
  policy: requireOperator,
  description: "The Turnstile site key of the sign-up and whether the secret is set; the secret is never returned.",
  responses: { 200: json(Turnstile), ...problemResponses },
});

const saveTurnstileRoute = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/turnstile",
  operationId: "cloudOperator.saveTurnstile",
  policy: requireOperator,
  secrets: ["secret"],
  description: "Saves the Turnstile site key and secret of the sign-up; the secret is write-only.",
  request: body(TurnstileInput),
  responses: { 200: json(Turnstile), ...problemResponses },
});

const removeTurnstileRoute = defineRoute({
  method: "delete",
  path: "/v1/cloud/operator/turnstile",
  operationId: "cloudOperator.removeTurnstile",
  policy: requireOperator,
  description: "Removes the Turnstile secret; the sign-up stays closed until a new one is saved.",
  responses: { 200: json(Turnstile), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listConsoleVendors(c.var.deps, c.req.valid("query")), 200));
  app.openapi(paidVendors, async (c) => c.json(await listPaidLiveVendors(c.var.deps), 200));
  app.openapi(plans, async (c) => c.json(await listConsolePlans(c.var.deps), 200));
  app.openapi(get, async (c) => c.json(await getConsoleVendor(c.var.deps, c.req.valid("param").id), 200));
  app.openapi(events, async (c) =>
    c.json(await listConsoleEvents(c.var.deps, c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(assignPlan, async (c) =>
    c.json(
      await assignConsolePlan(c.var.deps, currentSession(c), c.req.valid("param").id, c.req.valid("json").planKey),
      200,
    ),
  );
  app.openapi(rotateKey, async (c) =>
    c.json(await rotateConsoleKey(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
  app.openapi(resetSecondFactor, async (c) => {
    const { id, userId } = c.req.valid("param");
    return c.json(await resetConsoleSecondFactor(c.var.deps, currentSession(c), id, userId), 200);
  });
  app.openapi(getTurnstileRoute, async (c) => c.json(await getTurnstile(c.var.deps), 200));
  app.openapi(saveTurnstileRoute, async (c) =>
    c.json(await saveTurnstile(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
  app.openapi(removeTurnstileRoute, async (c) => c.json(await removeTurnstile(c.var.deps, currentSession(c)), 200));
}
