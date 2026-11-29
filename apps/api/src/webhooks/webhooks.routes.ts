import { z } from "@hono/zod-openapi";
import { modeSchema } from "@marquekey/contracts/primitives";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../infra/http.ts";
import {
  createWebhook,
  deleteWebhook,
  getWebhook,
  listDeliveries,
  listWebhooks,
  retryDelivery,
  rotateWebhookSecret,
  updateWebhook,
  WEBHOOK_EVENTS,
} from "./webhooks.service.ts";

const Webhook = z
  .object({
    id: z.string(),
    mode: modeSchema,
    url: z.string(),
    events: z.array(z.string()),
    productIds: z.array(z.string()).nullable(),
    active: z.boolean(),
    dualSigningUntil: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Webhook");

const WebhookOneTimeSecret = z.object({ webhook: Webhook, signingSecret: z.string() }).openapi("WebhookOneTimeSecret");

const Delivery = z
  .object({
    id: z.string(),
    webhookId: z.string(),
    eventId: z.string(),
    eventAction: z.string().nullable(),
    status: z.enum(["pending", "delivered", "failed", "dead"]),
    attempts: z.number(),
    lastResponseCode: z.number().nullable(),
    lastError: z.string().nullable(),
    nextAttemptAt: z.string().nullable(),
    deliveredAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("WebhookDelivery");

const url = z.string().trim().min(1).max(2000);
const eventNames = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);

const list = defineRoute({
  method: "get",
  path: "/v1/webhooks",
  operationId: "webhooks.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(Webhook)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/webhooks/{id}",
  operationId: "webhooks.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Webhook), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/webhooks",
  operationId: "webhooks.create",
  policy: requireCredential,
  secrets: ["signingSecret"],
  request: body(
    z
      .strictObject({
        url,
        events: eventNames,
        productIds: z.array(idSchema()).min(1).max(50).optional(),
      })
      .openapi("WebhookInput", {
        example: { url: "https://hooks.marquekey.com/marquekey", events: ["license.created"] },
      }),
  ),
  responses: { 201: json(WebhookOneTimeSecret, "Created; the signing secret is shown only once"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/webhooks/{id}",
  operationId: "webhooks.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ url: url.optional(), events: eventNames.optional(), active: z.boolean().optional() })
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("WebhookPatch", { example: { active: false } }),
    ),
  },
  responses: { 200: json(Webhook), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/webhooks/{id}",
  operationId: "webhooks.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const rotateSecret = defineRoute({
  method: "post",
  path: "/v1/webhooks/{id}/rotate-secret",
  operationId: "webhooks.rotateSecret",
  policy: requireCredential,
  secrets: ["signingSecret"],
  request: { params: IdParam },
  responses: {
    200: json(WebhookOneTimeSecret, "The new signing secret is shown only once; the old one signs too for a while"),
    ...problemResponses,
  },
});

const listDeliveriesRoute = defineRoute({
  method: "get",
  path: "/v1/webhooks/{id}/deliveries",
  operationId: "webhooks.listDeliveries",
  policy: requireCredential,
  request: { params: IdParam, query: PageQuery },
  responses: { 200: json(page(Delivery)), ...problemResponses },
});

const retry = defineRoute({
  method: "post",
  path: "/v1/webhook-deliveries/{id}/retry",
  operationId: "webhooks.retryDelivery",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Delivery), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listWebhooks(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getWebhook(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createWebhook(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(await updateWebhook(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    await deleteWebhook(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(rotateSecret, async (c) =>
    c.json(await rotateWebhookSecret(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(listDeliveriesRoute, async (c) =>
    c.json(await listDeliveries(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(retry, async (c) =>
    c.json(await retryDelivery(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
