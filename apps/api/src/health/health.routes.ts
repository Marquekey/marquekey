import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { checkReadiness } from "./health.service.ts";

const live = defineRoute({
  method: "get",
  path: "/healthz",
  operationId: "health.live",
  policy: PUBLIC,
  responses: { 200: json(z.object({ status: z.literal("ok") }).openapi("Liveness")) },
});

const ready = defineRoute({
  method: "get",
  path: "/readyz",
  operationId: "health.ready",
  policy: PUBLIC,
  responses: {
    200: json(
      z
        .object({ status: z.literal("ok"), database: z.literal("up"), migrations: z.number().int() })
        .openapi("Readiness"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(live, (c) => c.json({ status: "ok" as const }, 200));
  app.openapi(ready, async (c) => c.json(await checkReadiness(c.var.deps), 200));
}
