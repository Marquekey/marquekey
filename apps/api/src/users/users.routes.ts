import { z } from "@hono/zod-openapi";
import { AUTH_METHODS, SESSION_KINDS } from "@marquekey/db/sessions";
import { SOCIAL_PROVIDERS } from "@marquekey/db/social-providers";
import { ACCESS_LEVELS, ROLES } from "@marquekey/platform/roles";
import { currentSession, requireSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { getMe, updateMe } from "./users.service.ts";

const Me = z
  .object({
    user: z.object({
      id: z.string(),
      email: z.string(),
      name: z.string(),
      locale: z.string().nullable(),
      isInstanceOperator: z.boolean(),
      emailLogin: z.boolean(),
      twoFactorEnabled: z.boolean(),
      hasPasskey: z.boolean(),
      socialAccounts: z.array(z.object({ id: z.string(), provider: z.enum(SOCIAL_PROVIDERS), linkedAt: z.string() })),
      createdAt: z.string(),
    }),
    session: z.object({
      id: z.string(),
      kind: z.enum(SESSION_KINDS),
      authMethod: z.enum(AUTH_METHODS),
      ssoConnectionId: z.string().nullable(),
      authenticatedAt: z.string(),
      secondFactorAt: z.string().nullable(),
      isSecondFactorDeferred: z.boolean(),
      expiresAt: z.string(),
      idleExpiresAt: z.string(),
      vendorId: z.string().nullable(),
    }),
    vendors: z.array(
      z.object({
        membershipId: z.string(),
        id: z.string(),
        name: z.string(),
        slug: z.string(),
        role: z.enum(ROLES),
        resellerId: z.string().nullable(),
        grants: z.array(
          z.object({ productId: z.string(), levels: z.record(z.string(), z.enum(ACCESS_LEVELS)) }).openapi("MeGrant", {
            description: "product grants of the user in this vendor: the access level of each product permission",
          }),
        ),
      }),
    ),
  })
  .openapi("Me");

const getMeRoute = defineRoute({
  method: "get",
  path: "/v1/me",
  operationId: "me.get",
  policy: requireSession,
  responses: { 200: json(Me), ...problemResponses },
});

const updateMeRoute = defineRoute({
  method: "patch",
  path: "/v1/me",
  operationId: "me.update",
  policy: requireSession,
  request: body(
    z
      .strictObject({
        name: z.string().trim().min(1).max(100).optional(),
        locale: z.string().max(10).nullable().optional(),
      })
      .openapi("MeUpdate"),
  ),
  responses: { 200: json(Me), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(getMeRoute, async (c) => c.json(await getMe(c.var.deps, currentSession(c)), 200));
  app.openapi(updateMeRoute, async (c) =>
    c.json(await updateMe(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
}
