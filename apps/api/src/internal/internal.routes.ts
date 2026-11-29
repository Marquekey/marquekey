import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { checkTlsAllowed, INTERNAL_HEADER } from "./internal.service.ts";

const tlsAllowed = defineRoute({
  method: "get",
  path: "/v1/internal/tls-allowed",
  operationId: "tlsAllowed.get",
  policy: PUBLIC,
  request: { query: z.object({ domain: z.string().optional() }) },
  responses: { 200: json(z.object({ allowed: z.literal(true) }).openapi("TlsAllowed")), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(tlsAllowed, async (c) =>
    c.json(
      await checkTlsAllowed(
        c.var.deps,
        c.var.clientIp,
        c.req.header(INTERNAL_HEADER),
        c.req.valid("query").domain ?? "",
      ),
      200,
    ),
  );
}
