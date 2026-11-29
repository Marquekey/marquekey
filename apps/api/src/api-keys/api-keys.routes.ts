import { z } from "@hono/zod-openapi";
import { modeSchema } from "@marquekey/contracts/primitives";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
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
import { API_KEY_SCOPES } from "./api-keys.catalog.ts";
import { apiKeyLimits, createApiKey, listApiKeys, revokeApiKey } from "./api-keys.service.ts";

const ApiKey = z
  .object({
    id: z.string(),
    name: z.string(),
    mode: modeSchema,
    keyPrefix: z.string(),
    scopes: z.array(z.string()),
    productIds: z.array(z.string()).nullable(),
    status: z.enum(["active", "expired", "revoked"]),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi("ApiKey");

const list = defineRoute({
  method: "get",
  path: "/v1/api-keys",
  operationId: "apiKeys.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(ApiKey)), ...problemResponses },
});

const limits = defineRoute({
  method: "get",
  path: "/v1/api-keys/limits",
  operationId: "apiKeys.limits",
  policy: requireCredential,
  responses: {
    200: json(z.object({ maxExpiresInDays: z.number().int() }).openapi("ApiKeyLimits")),
    ...problemResponses,
  },
});

const create = defineRoute({
  method: "post",
  path: "/v1/api-keys",
  operationId: "apiKeys.create",
  policy: requireCookieSession,
  secrets: ["secret"],
  request: body(
    z
      .strictObject({
        name: z.string().trim().min(1).max(100),
        scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
        productIds: z.array(idSchema()).min(1).max(50).optional(),
        expiresInDays: z.number().int().min(1).optional(),
      })
      .openapi("ApiKeyInput", { example: { name: "CI", scopes: ["licenses:read"] } }),
  ),
  responses: {
    201: json(z.object({ apiKey: ApiKey, secret: z.string() }).openapi("ApiKeyOneTimeSecret")),
    ...problemResponses,
  },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/api-keys/{id}",
  operationId: "apiKeys.revoke",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listApiKeys(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(limits, async (c) => c.json(await apiKeyLimits(c.var.deps), 200));
  app.openapi(create, async (c) =>
    c.json(await createApiKey(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeApiKey(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
