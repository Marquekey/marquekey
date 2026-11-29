import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { getAuthPolicy, updateAuthPolicy } from "./auth-policies.service.ts";

const Limits = z.object({
  sessionMaxAgeHours: z.number().int().nullable(),
  sessionIdleMinutes: z.number().int().nullable(),
});

const AuthPolicy = Limits.extend({
  ssoRequired: z.boolean(),
  instance: z.object({ sessionMaxAgeHours: z.number().int(), sessionIdleMinutes: z.number().int() }),
}).openapi("AuthPolicy");

const get = defineRoute({
  method: "get",
  path: "/v1/auth-policy",
  operationId: "authPolicy.get",
  policy: requireCredential,
  responses: { 200: json(AuthPolicy), ...problemResponses },
});

const update = defineRoute({
  method: "put",
  path: "/v1/auth-policy",
  operationId: "authPolicy.update",
  policy: requireCookieSession,
  request: body(
    z
      .strictObject({
        sessionMaxAgeHours: z.number().int().min(1).nullable(),
        sessionIdleMinutes: z.number().int().min(1).nullable(),
        ssoRequired: z.boolean().optional(),
      })
      .openapi("AuthPolicyInput", { example: { sessionMaxAgeHours: 8, sessionIdleMinutes: 60 } }),
  ),
  responses: { 200: json(AuthPolicy), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) => c.json(await getAuthPolicy(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(update, async (c) =>
    c.json(await updateAuthPolicy(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
}
