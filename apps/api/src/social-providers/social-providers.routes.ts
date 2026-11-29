import { z } from "@hono/zod-openapi";
import { SOCIAL_PROVIDERS } from "@marquekey/db/social-providers";
import { currentSession, PUBLIC, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, page, problemResponses } from "../infra/http.ts";
import {
  authOptions,
  listSocialProviders,
  removeSocialProvider,
  updateSocialProvider,
} from "./social-providers.service.ts";

const Provider = z
  .object({
    provider: z.enum(SOCIAL_PROVIDERS),
    clientId: z.string().nullable(),
    isConfigured: z.boolean(),
    redirectUrl: z.string(),
    updatedAt: z.string().nullable(),
  })
  .openapi("SocialProvider");

const ProviderParam = z.object({ provider: z.enum(SOCIAL_PROVIDERS) });

const options = defineRoute({
  method: "get",
  path: "/v1/auth-options",
  operationId: "authOptions.get",
  policy: PUBLIC,
  responses: {
    200: json(
      z
        .object({
          passkeysEnabled: z.boolean(),
          socialProviders: z.array(z.enum(SOCIAL_PROVIDERS)),
          credentialRules: z.object({ minLength: z.number().int() }),
          turnstileSiteKey: z.string().nullable(),
          isCloud: z.boolean(),
        })
        .openapi("AuthOptions"),
    ),
  },
});

const list = defineRoute({
  method: "get",
  path: "/v1/social-providers",
  operationId: "socialProviders.list",
  policy: requireOperator,
  responses: { 200: json(page(Provider)), ...problemResponses },
});

const update = defineRoute({
  method: "put",
  path: "/v1/social-providers/{provider}",
  operationId: "socialProviders.update",
  policy: requireOperator,
  secrets: ["clientSecret"],
  request: {
    params: ProviderParam,
    ...body(
      z
        .strictObject({
          clientId: z.string().trim().min(1).max(256),
          clientSecret: z.string().min(1).max(512).optional(),
        })
        .openapi("SocialProviderInput", { example: { clientId: "client-id", clientSecret: "client-secret" } }),
    ),
  },
  responses: { 200: json(Provider), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/social-providers/{provider}",
  operationId: "socialProviders.remove",
  policy: requireOperator,
  request: { params: ProviderParam },
  responses: { 200: json(Provider), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(options, async (c) => c.json(await authOptions(c.var.deps), 200));
  app.openapi(list, async (c) => c.json(await listSocialProviders(c.var.deps), 200));
  app.openapi(update, async (c) =>
    c.json(
      await updateSocialProvider(c.var.deps, currentSession(c), c.req.valid("param").provider, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(remove, async (c) =>
    c.json(await removeSocialProvider(c.var.deps, currentSession(c), c.req.valid("param").provider), 200),
  );
}
