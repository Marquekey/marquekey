import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses, StatusResponse } from "../infra/http.ts";
import { TEXT_KEYS } from "./text-overrides.keys.ts";
import { KeyParam, ListQuery, listTexts, putText, resetText, ScopeQuery, TextInput } from "./text-overrides.service.ts";

const Texts = z
  .object({
    maxCharacters: z.number().int(),
    keys: z.array(
      z.object({
        textKey: z.enum(TEXT_KEYS),
        overrides: z.array(z.object({ locale: z.string(), value: z.string(), updatedAt: z.string() })),
      }),
    ),
  })
  .openapi("TextOverrides");

const Text = z
  .object({
    textKey: z.enum(TEXT_KEYS),
    locale: z.string(),
    productId: z.string().nullable(),
    value: z.string(),
    updatedAt: z.string(),
  })
  .openapi("TextOverride");

const list = defineRoute({
  method: "get",
  path: "/v1/text-overrides",
  operationId: "textOverrides.list",
  policy: requireCredential,
  request: { query: ListQuery },
  responses: { 200: json(Texts), ...problemResponses },
});

const put = defineRoute({
  method: "put",
  path: "/v1/text-overrides/{textKey}",
  operationId: "textOverrides.put",
  policy: requireCredential,
  request: { params: KeyParam, ...body(TextInput) },
  responses: { 200: json(Text), ...problemResponses },
});

const reset = defineRoute({
  method: "delete",
  path: "/v1/text-overrides/{textKey}",
  operationId: "textOverrides.reset",
  policy: requireCredential,
  request: { params: KeyParam, query: ScopeQuery },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listTexts(c.var.deps, currentPrincipal(c), c.req.valid("query").productId ?? null), 200),
  );
  app.openapi(put, async (c) =>
    c.json(await putText(c.var.deps, currentPrincipal(c), c.req.valid("param").textKey, c.req.valid("json")), 200),
  );
  app.openapi(reset, async (c) => {
    const query = c.req.valid("query");
    return c.json(
      await resetText(c.var.deps, currentPrincipal(c), c.req.valid("param").textKey, {
        locale: query.locale,
        productId: query.productId ?? null,
      }),
      200,
    );
  });
}
