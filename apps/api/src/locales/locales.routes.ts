import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json } from "../infra/http.ts";
import { LocalesSchema } from "./locales.schemas.ts";
import { listLocales } from "./locales.service.ts";

const list = defineRoute({
  method: "get",
  path: "/v1/locales",
  operationId: "locales.list",
  policy: PUBLIC,
  responses: { 200: json(LocalesSchema) },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listLocales(c.var.deps), 200));
}
