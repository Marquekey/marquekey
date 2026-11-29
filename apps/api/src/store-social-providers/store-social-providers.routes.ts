import { z } from "@hono/zod-openapi";
import { STORE_SOCIAL_PROVIDERS } from "@marquekey/db/store-users";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import {
  listStoreSocialProviders,
  removeStoreSocialProvider,
  updateStoreSocialProvider,
} from "./store-social-providers.service.ts";

const Provider = z
  .object({
    provider: z.enum(STORE_SOCIAL_PROVIDERS),
    clientId: z.string().nullable(),
    isConfigured: z.boolean(),
    enabled: z.boolean(),
    redirectUrls: z.array(z.string()),
    updatedAt: z.string().nullable(),
  })
  .openapi("StoreSocialProvider");

const ProviderParam = z.object({ provider: z.enum(STORE_SOCIAL_PROVIDERS) });

const list = defineRoute({
  method: "get",
  path: "/v1/store-social-providers",
  operationId: "storeSocialProviders.list",
  policy: requireCookieSession,
  responses: {
    200: json(z.object({ providers: z.array(Provider) }).openapi("StoreSocialProviders")),
    ...problemResponses,
  },
});

const update = defineRoute({
  method: "put",
  path: "/v1/store-social-providers/{provider}",
  operationId: "storeSocialProviders.update",
  policy: requireCookieSession,
  secrets: ["clientSecret"],
  request: {
    params: ProviderParam,
    ...body(
      z
        .strictObject({
          clientId: z.string().trim().min(1).max(256),
          clientSecret: z.string().min(1).max(512).optional(),
          enabled: z.boolean().default(true),
        })
        .openapi("StoreSocialProviderInput", {
          example: { clientId: "client-id", clientSecret: "client-secret", enabled: true },
        }),
    ),
  },
  responses: { 200: json(Provider), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/store-social-providers/{provider}",
  operationId: "storeSocialProviders.remove",
  policy: requireCookieSession,
  request: { params: ProviderParam },
  responses: { 200: json(Provider), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listStoreSocialProviders(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(update, async (c) =>
    c.json(
      await updateStoreSocialProvider(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").provider,
        c.req.valid("json"),
      ),
      200,
    ),
  );
  app.openapi(remove, async (c) =>
    c.json(await removeStoreSocialProvider(c.var.deps, currentPrincipal(c), c.req.valid("param").provider), 200),
  );
}
