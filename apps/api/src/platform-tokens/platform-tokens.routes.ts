import { z } from "@hono/zod-openapi";
import { currentSession, requireOperator, requireOperatorOrToken } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { createPlatformToken, listPlatformTokens, revokePlatformToken } from "./platform-tokens.service.ts";

const PlatformToken = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    status: z.enum(["active", "expired", "revoked"]),
    createdBy: z.object({ id: z.string(), email: z.string(), name: z.string() }).nullable(),
    createdAt: z.string(),
    expiresAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi("PlatformToken");

const list = defineRoute({
  method: "get",
  path: "/v1/platform-tokens",
  operationId: "platformTokens.list",
  policy: requireOperatorOrToken,
  request: { query: PageQuery },
  responses: { 200: json(page(PlatformToken)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/platform-tokens",
  operationId: "platformTokens.create",
  policy: requireOperator,
  secrets: ["secret"],
  request: body(
    z
      .strictObject({ name: z.string().trim().min(1).max(100), expiresInDays: z.number().int().min(1) })
      .openapi("PlatformTokenInput", { example: { name: "Monitoring", expiresInDays: 30 } }),
  ),
  responses: {
    201: json(z.object({ token: PlatformToken, secret: z.string() }).openapi("PlatformTokenOneTimeSecret")),
    ...problemResponses,
  },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/platform-tokens/{id}",
  operationId: "platformTokens.revoke",
  policy: requireOperator,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listPlatformTokens(c.var.deps, c.req.valid("query")), 200));
  app.openapi(create, async (c) =>
    c.json(await createPlatformToken(c.var.deps, currentSession(c), c.req.valid("json")), 201),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokePlatformToken(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
}
