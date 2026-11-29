import { z } from "@hono/zod-openapi";
import { CLOUD_PRICE_INTERVALS } from "@marquekey/db/cloud-plans";
import { VENDOR_STATUSES } from "@marquekey/db/vendors";
import { currentPrincipal, PUBLIC, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import {
  changeSubscription,
  createCheckout,
  createPortalSession,
  getVendorBilling,
  setCancelAtPeriodEnd,
  syncSubscription,
} from "./cloud-billing.subscription.ts";
import { receiveStripeWebhook } from "./cloud-billing.webhook.ts";

const SIGNATURE_HEADER = "stripe-signature";

const Limits = z.object({
  activeLicenses: z.number().int(),
  products: z.number().int(),
  users: z.number().int(),
  domains: z.number().int(),
});

const VendorBilling = z
  .object({
    hasBilling: z.boolean(),
    hasCustomer: z.boolean(),
    currency: z.string(),
    plan: z
      .object({
        id: z.string(),
        planKey: z.string(),
        name: z.string(),
        isManagedByOperator: z.boolean(),
        since: z.string().nullable(),
      })
      .nullable(),
    limits: Limits.nullable(),
    usage: Limits,
    overLimitSince: z.string().nullable(),
    overLimitGraceEndsAt: z.string().nullable(),
    noticePercent: z.number().int().nullable(),
    status: z.enum(VENDOR_STATUSES),
    readOnlyAt: z.string().nullable(),
    subscription: z
      .object({
        status: z.string(),
        currentPeriodEnd: z.string().nullable(),
        cancelAtPeriodEnd: z.boolean(),
        pastDueSince: z.string().nullable(),
        lastPaymentError: z.string().nullable(),
        price: z.object({ amount: z.number().int(), interval: z.enum(CLOUD_PRICE_INTERVALS) }).nullable(),
      })
      .nullable(),
    plans: z.array(
      z.object({
        id: z.string(),
        planKey: z.string(),
        name: z.string(),
        supportLevel: z.string(),
        sla: z.string(),
        limits: Limits,
        hasCustomDomains: z.boolean(),
        hasPoweredBy: z.boolean(),
        prices: z.array(z.object({ interval: z.enum(CLOUD_PRICE_INTERVALS), amount: z.number().int() })),
      }),
    ),
  })
  .openapi("CloudBilling");

const PlanChoice = z
  .strictObject({ planId: idSchema(), interval: z.enum(CLOUD_PRICE_INTERVALS).default("month") })
  .openapi("CloudBillingPlanChoice", { example: { planId: "cpl_01JB7P9K2AQ3XWZ4Y5V6T7S8R9", interval: "month" } });

const Redirect = z.object({ url: z.string() }).openapi("CloudBillingRedirect");

const Received = z.object({ received: z.literal(true) }).openapi("CloudStripeEventReceived");

const get = defineRoute({
  method: "get",
  path: "/v1/cloud/billing",
  operationId: "cloudBilling.get",
  policy: requireCookieSession,
  description: "The plan, usage, subscription and purchasable plans of the vendor; only in cloud.",
  responses: { 200: json(VendorBilling), ...problemResponses },
});

const checkout = defineRoute({
  method: "post",
  path: "/v1/cloud/billing/checkout",
  operationId: "cloudBilling.checkout",
  policy: requireCookieSession,
  description:
    "Opens a Stripe Checkout session for a paid plan and returns the address to redirect to; a previous open session of the vendor expires.",
  request: body(PlanChoice),
  responses: { 200: json(Redirect), ...problemResponses },
});

const change = defineRoute({
  method: "put",
  path: "/v1/cloud/billing/subscription",
  operationId: "cloudBilling.change",
  policy: requireCookieSession,
  description:
    "Moves the live subscription to another plan: a larger price in the same billing period is charged at once with proration, a smaller one gives credit, and another billing period starts a new period invoiced at once.",
  request: body(PlanChoice),
  responses: { 200: json(VendorBilling), ...problemResponses },
});

const cancel = defineRoute({
  method: "post",
  path: "/v1/cloud/billing/cancel",
  operationId: "cloudBilling.cancel",
  policy: requireCookieSession,
  description: "Goes back to Dev at the end of the paid period.",
  responses: { 200: json(VendorBilling), ...problemResponses },
});

const resume = defineRoute({
  method: "post",
  path: "/v1/cloud/billing/resume",
  operationId: "cloudBilling.resume",
  policy: requireCookieSession,
  description: "Keeps the current plan: undoes the move to Dev before the paid period ends.",
  responses: { 200: json(VendorBilling), ...problemResponses },
});

const sync = defineRoute({
  method: "post",
  path: "/v1/cloud/billing/sync",
  operationId: "cloudBilling.sync",
  policy: requireCookieSession,
  description: "Reads the live subscription from Stripe and applies it without waiting for the webhook.",
  responses: { 200: json(VendorBilling), ...problemResponses },
});

const portal = defineRoute({
  method: "post",
  path: "/v1/cloud/billing/portal",
  operationId: "cloudBilling.portal",
  policy: requireCookieSession,
  description: "Opens the Stripe Customer Portal to change the card and see the invoices.",
  responses: { 200: json(Redirect), ...problemResponses },
});

const webhook = defineRoute({
  method: "post",
  path: "/v1/cloud/stripe/webhook",
  operationId: "cloudBilling.webhook",
  policy: PUBLIC,
  description:
    "Webhook of the Stripe account of the operator, which charges the vendors. The raw body is verified with the Stripe-Signature header; repeated and unknown events answer 200.",
  responses: { 200: json(Received), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) => c.json(await getVendorBilling(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(checkout, async (c) =>
    c.json(await createCheckout(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(change, async (c) =>
    c.json(await changeSubscription(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(cancel, async (c) => c.json(await setCancelAtPeriodEnd(c.var.deps, currentPrincipal(c), true), 200));
  app.openapi(resume, async (c) => c.json(await setCancelAtPeriodEnd(c.var.deps, currentPrincipal(c), false), 200));
  app.openapi(sync, async (c) => c.json(await syncSubscription(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(portal, async (c) => c.json(await createPortalSession(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(webhook, async (c) =>
    c.json(
      await receiveStripeWebhook(c.var.deps, {
        payload: await c.req.text(),
        signature: c.req.header(SIGNATURE_HEADER),
      }),
      200,
    ),
  );
}
