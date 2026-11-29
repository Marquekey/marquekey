import { z } from "@hono/zod-openapi";
import { requireCredential } from "../../../../authz.ts";
import type { App } from "../../../../context.ts";
import { defineRoute, json, problemResponses } from "../../../../http.ts";

const list = defineRoute({
  method: "get",
  path: "/v1/gizmos",
  operationId: "gizmos.list",
  policy: requireCredential,
  responses: { 200: json(z.object({ data: z.array(z.string()) })), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, (c) => c.json({ data: [] }, 200));
}
