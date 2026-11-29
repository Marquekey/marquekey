import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { ORDER_STATUSES } from "@marquekey/db/orders";
import { SUBSCRIPTION_KINDS, SUBSCRIPTION_STATUSES } from "@marquekey/db/subscriptions";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { receiveConnectEvent, receiveConnectionEvent } from "./stripe-events.service.ts";
import {
  cancelSubscription,
  getOrder,
  getSubscription,
  listOrders,
  listSubscriptions,
  retryOrder,
  syncNow,
} from "./stripe-events.vendor.ts";

const Received = z.object({ received: z.literal(true) }).openapi("StripeEventReceived");

const SIGNATURE_HEADER = "stripe-signature";

const connectionWebhook = defineRoute({
  method: "post",
  path: "/v1/stripe/webhook/{connectionId}",
  operationId: "stripeEvents.receive",
  policy: PUBLIC,
  description:
    "Stripe webhook of a connection made with a restricted key. The raw body is verified with the Stripe-Signature header and the signing secret of the connection; repeated and unknown events answer 200.",
  request: { params: z.object({ connectionId: idSchema() }) },
  responses: { 200: json(Received), ...problemResponses },
});

const connectWebhook = defineRoute({
  method: "post",
  path: "/v1/stripe/connect-webhook/{mode}",
  operationId: "stripeEvents.receiveConnect",
  policy: PUBLIC,
  description:
    "Stripe Connect platform webhook of a mode; each event goes to the connections of its account. The raw body is verified with the Stripe-Signature header.",
  request: { params: z.object({ mode: liveOrTestSchema }) },
  responses: { 200: json(Received), ...problemResponses },
});

const Order = z
  .object({
    id: z.string(),
    productId: z.string(),
    kind: z.string(),
    status: z.enum(ORDER_STATUSES),
    mismatchReason: z.string().nullable(),
    isRetryable: z.boolean(),
    customerId: z.string(),
    licenseId: z.string().nullable(),
    amount: z.number().int(),
    currency: z.string(),
    paidAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Order");

const listOrdersRoute = defineRoute({
  method: "get",
  path: "/v1/orders",
  operationId: "orders.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      status: z.enum(ORDER_STATUSES).optional(),
      customerId: idSchema().optional(),
      licenseId: idSchema().optional(),
    }),
  },
  responses: { 200: json(page(Order)), ...problemResponses },
});

const getOrderRoute = defineRoute({
  method: "get",
  path: "/v1/orders/{id}",
  operationId: "orders.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Order), ...problemResponses },
});

const retry = defineRoute({
  method: "post",
  path: "/v1/orders/{id}/retry",
  operationId: "orders.retry",
  policy: requireCredential,
  description:
    "Issues again the license of a paid order that ended as mismatch because its terms did not validate, with what Stripe charged.",
  request: { params: IdParam },
  responses: { 200: json(Order), ...problemResponses },
});

const SyncRequested = z
  .object({ id: z.string(), status: z.string(), syncRequestedAt: z.string() })
  .openapi("SubscriptionSyncRequested");

const Subscription = z
  .object({
    id: z.string(),
    productId: z.string(),
    licenseId: z.string().nullable(),
    kind: z.enum(SUBSCRIPTION_KINDS),
    status: z.enum(SUBSCRIPTION_STATUSES),
    currentPeriodEnd: z.string().nullable(),
    cancelAtPeriodEnd: z.boolean(),
    lastPaymentError: z.string().nullable(),
    lastPaymentFailedAt: z.string().nullable(),
    syncedAt: z.string().nullable(),
    isSynced: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("Subscription");

const listSubscriptionsRoute = defineRoute({
  method: "get",
  path: "/v1/subscriptions",
  operationId: "subscriptions.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      status: z.enum(SUBSCRIPTION_STATUSES).optional(),
      licenseId: idSchema().optional(),
    }),
  },
  responses: { 200: json(page(Subscription)), ...problemResponses },
});

const getSubscriptionRoute = defineRoute({
  method: "get",
  path: "/v1/subscriptions/{id}",
  operationId: "subscriptions.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Subscription), ...problemResponses },
});

const sync = defineRoute({
  method: "post",
  path: "/v1/subscriptions/{id}/sync",
  operationId: "subscriptions.sync",
  policy: requireCredential,
  description: "Queues a read of the subscription from Stripe; the last read wins.",
  request: { params: IdParam },
  responses: { 202: json(SyncRequested), ...problemResponses },
});

const CancelInput = z
  .strictObject({ atPeriodEnd: z.boolean().default(true) })
  .openapi("SubscriptionCancelInput", { example: { atPeriodEnd: true } });

const cancel = defineRoute({
  method: "post",
  path: "/v1/subscriptions/{id}/cancel",
  operationId: "subscriptions.cancel",
  policy: requireCredential,
  description:
    "Cancels the subscription in Stripe, at the end of the paid period (default) or right away. The license keeps working until its contract ends.",
  request: { params: IdParam, ...body(CancelInput) },
  responses: { 200: json(Subscription), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(connectionWebhook, async (c) => {
    const payload = await c.req.text();
    await receiveConnectionEvent(
      c.var.deps,
      c.req.valid("param").connectionId,
      payload,
      c.req.header(SIGNATURE_HEADER),
    );
    return c.json({ received: true as const }, 200);
  });
  app.openapi(connectWebhook, async (c) => {
    const payload = await c.req.text();
    await receiveConnectEvent(c.var.deps, c.req.valid("param").mode, payload, c.req.header(SIGNATURE_HEADER));
    return c.json({ received: true as const }, 200);
  });
  app.openapi(listOrdersRoute, async (c) =>
    c.json(await listOrders(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(listSubscriptionsRoute, async (c) =>
    c.json(await listSubscriptions(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(getOrderRoute, async (c) =>
    c.json(await getOrder(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(getSubscriptionRoute, async (c) =>
    c.json(await getSubscription(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(retry, async (c) =>
    c.json(await retryOrder(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(cancel, async (c) =>
    c.json(
      await cancelSubscription(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(sync, async (c) => c.json(await syncNow(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 202));
}
