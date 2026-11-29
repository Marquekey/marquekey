import { z } from "@hono/zod-openapi";
import { BREAK_GLASS_LEVELS } from "@marquekey/db/break-glass";
import { currentSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { listBreakGlass, openBreakGlass, revokeBreakGlass } from "./break-glass.service.ts";

const Grant = z
  .object({
    id: z.string(),
    user: z.object({ id: z.string(), email: z.string() }),
    level: z.enum(BREAK_GLASS_LEVELS),
    reason: z.string(),
    expiresAt: z.string(),
    revokedAt: z.string().nullable(),
    createdAt: z.string(),
    isActive: z.boolean(),
  })
  .openapi("BreakGlassGrant");

const list = defineRoute({
  method: "get",
  path: "/v1/break-glass",
  operationId: "breakGlass.list",
  policy: requireOperator,
  request: { query: PageQuery },
  responses: { 200: json(page(Grant)), ...problemResponses },
});

const open = defineRoute({
  method: "post",
  path: "/v1/break-glass",
  operationId: "breakGlass.open",
  policy: requireOperator,
  request: body(
    z
      .strictObject({
        level: z.enum(BREAK_GLASS_LEVELS),
        reason: z.string().trim().min(1).max(500),
        minutes: z.number().int().min(1),
      })
      .openapi("BreakGlassInput", {
        example: { level: "read", reason: "Support ticket 4521: the owner cannot sign in", minutes: 30 },
      }),
  ),
  responses: { 201: json(Grant), ...problemResponses },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/break-glass/{id}",
  operationId: "breakGlass.revoke",
  policy: requireOperator,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listBreakGlass(c.var.deps, c.req.valid("query")), 200));
  app.openapi(open, async (c) => c.json(await openBreakGlass(c.var.deps, currentSession(c), c.req.valid("json")), 201));
  app.openapi(revoke, async (c) =>
    c.json(await revokeBreakGlass(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
}
