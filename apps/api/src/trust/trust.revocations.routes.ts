import { z } from "@hono/zod-openapi";
import { revocationsQuerySchema } from "@marquekey/contracts/instance";
import { currentPrincipal, PUBLIC, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { instanceRevocations, uploadRevocations } from "./trust.revocations.ts";
import { JWS_MAX_BYTES, ModeParams } from "./trust.schemas.ts";

const upload = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/revocations",
  operationId: "revocations.upload",
  policy: requireCookieSession,
  request: {
    params: ModeParams,
    ...body(
      z
        .strictObject({ revocation: z.string().min(1).max(JWS_MAX_BYTES) })
        .openapi("RevocationInput", { example: { revocation: "<revocation+jwt signed by the root app>" } }),
    ),
  },
  responses: {
    200: json(z.object({ seq: z.number().int(), revoked: z.array(z.string()) }).openapi("RevocationUploaded")),
    ...problemResponses,
  },
});

const instanceList = defineRoute({
  method: "get",
  path: "/v1/instance/revocations",
  operationId: "instanceRevocations.list",
  policy: PUBLIC,
  request: {
    query: revocationsQuerySchema.extend({
      aud: revocationsQuerySchema.shape.aud.openapi({ example: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" }),
    }),
  },
  responses: {
    200: {
      description: "One revocation+jwt per active root, separated by a newline",
      content: { "text/plain": { schema: z.string() } },
    },
    204: { description: "No revocation list" },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(upload, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(
      await uploadRevocations(c.var.deps, currentPrincipal(c), id, mode, c.req.valid("json").revocation),
      200,
    );
  });
  app.openapi(instanceList, async (c) => {
    const { tokens, maxAge } = await instanceRevocations(c.var.deps, new URL(c.req.url).hostname, c.req.valid("query"));
    c.header("cache-control", `public, max-age=${maxAge}`);
    return tokens.length === 0 ? c.body(null, 204) : c.text(tokens.join("\n"), 200);
  });
}
