import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { completeConnect, reconnectConnection, startConnect } from "./stripe-connections.connect.ts";
import {
  assignConnection,
  connectWithKey,
  disconnectConnection,
  listConnections,
  testConnection,
} from "./stripe-connections.service.ts";

const SecretKey = z.string().trim().min(1).max(300);

const StripeConnection = z
  .object({
    id: z.string(),
    mode: z.string(),
    kind: z.enum(["api_key", "connect"]),
    accountId: z.string(),
    livemode: z.boolean(),
    status: z.enum(["active", "revoked", "error", "disconnected"]),
    lastError: z.string().nullable(),
    hasWebhookEndpoint: z.boolean(),
    productIds: z.array(z.string()),
    connectedAt: z.string(),
    disconnectedAt: z.string().nullable(),
  })
  .openapi("StripeConnection");

const Permission = z.object({ resource: z.string(), access: z.enum(["read", "write"]) });

const list = defineRoute({
  method: "get",
  path: "/v1/stripe/connections",
  operationId: "stripeConnections.list",
  policy: requireCookieSession,
  request: { query: PageQuery },
  responses: { 200: json(page(StripeConnection)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/stripe/connections",
  operationId: "stripeConnections.create",
  policy: requireCookieSession,
  secrets: ["secretKey"],
  request: body(
    z.strictObject({ secretKey: SecretKey }).openapi("StripeConnectionInput", {
      example: { secretKey: "rk_test_51ExampleRestrictedKey0000000000" },
    }),
  ),
  responses: {
    201: json(
      z
        .object({ connection: StripeConnection, warnings: z.array(z.enum(["secret_key"])) })
        .openapi("StripeConnectionCreated"),
    ),
    ...problemResponses,
  },
});

const reconnect = defineRoute({
  method: "post",
  path: "/v1/stripe/connections/{id}/reconnect",
  operationId: "stripeConnections.reconnect",
  policy: requireCookieSession,
  secrets: ["secretKey"],
  request: {
    params: IdParam,
    ...body(z.strictObject({ secretKey: SecretKey.optional() }).openapi("StripeReconnectInput", { example: {} })),
  },
  responses: {
    200: json(
      z
        .object({
          connection: StripeConnection.nullable(),
          authorizeUrl: z.string().nullable(),
          warnings: z.array(z.enum(["secret_key"])),
        })
        .openapi("StripeReconnected"),
    ),
    ...problemResponses,
  },
});

const probe = defineRoute({
  method: "post",
  path: "/v1/stripe/connections/{id}/test",
  operationId: "stripeConnections.test",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: {
    200: json(
      z
        .object({ connection: StripeConnection, isWorking: z.boolean(), missing: z.array(Permission) })
        .openapi("StripeConnectionTest"),
    ),
    ...problemResponses,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/stripe/connections/{id}",
  operationId: "stripeConnections.delete",
  policy: requireCookieSession,
  request: {
    params: IdParam,
    query: z.object({
      force: z.enum(["true", "false"]).optional(),
      confirm: z.string().max(255).optional(),
    }),
  },
  responses: { 200: json(StripeConnection), ...problemResponses },
});

const Assignment = z
  .object({ productId: z.string(), mode: z.string(), connectionId: z.string().nullable() })
  .openapi("StripeAssignment");

const ProductParam = z.object({ productId: idSchema() });

const assign = defineRoute({
  method: "put",
  path: "/v1/stripe/assignments/{productId}",
  operationId: "stripeConnections.assign",
  policy: requireCookieSession,
  request: {
    params: ProductParam,
    ...body(z.strictObject({ connectionId: idSchema() }).openapi("StripeAssignmentInput")),
  },
  responses: { 200: json(Assignment), ...problemResponses },
});

const unassign = defineRoute({
  method: "delete",
  path: "/v1/stripe/assignments/{productId}",
  operationId: "stripeConnections.unassign",
  policy: requireCookieSession,
  request: { params: ProductParam },
  responses: { 200: json(Assignment), ...problemResponses },
});

const start = defineRoute({
  method: "get",
  path: "/v1/stripe/connect/start",
  operationId: "stripeConnect.start",
  policy: requireCookieSession,
  responses: { 200: json(z.object({ url: z.string() }).openapi("StripeConnectStart")), ...problemResponses },
});

const callback = defineRoute({
  method: "get",
  path: "/v1/stripe/connect/callback",
  operationId: "stripeConnect.callback",
  policy: requireCookieSession,
  request: {
    query: z.object({
      code: z.string().max(500).optional(),
      state: z.string().max(2000).optional(),
      error: z.string().max(200).optional(),
      error_description: z.string().max(2000).optional(),
    }),
  },
  responses: { 302: { description: "Back to the dashboard" }, ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listConnections(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await connectWithKey(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(reconnect, async (c) =>
    c.json(
      await reconnectConnection(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("json").secretKey,
      ),
      200,
    ),
  );
  app.openapi(probe, async (c) =>
    c.json(await testConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(remove, async (c) => {
    const { force, confirm } = c.req.valid("query");
    return c.json(
      await disconnectConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id, {
        force: force === "true",
        confirm,
      }),
      200,
    );
  });
  app.openapi(assign, async (c) =>
    c.json(
      await assignConnection(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").productId,
        c.req.valid("json").connectionId,
      ),
      200,
    ),
  );
  app.openapi(unassign, async (c) =>
    c.json(await assignConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").productId, null), 200),
  );
  app.openapi(start, async (c) => c.json(await startConnect(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(callback, async (c) =>
    c.redirect(await completeConnect(c.var.deps, currentPrincipal(c), c.req.valid("query")), 302),
  );
}
