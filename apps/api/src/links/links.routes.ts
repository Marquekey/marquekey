import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { publicLinksV1Schema } from "@marquekey/contracts/public";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { requestedModeOf, siteHostOf } from "../infra/host-routing.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { publicLinks } from "./links.service.ts";

const LinksQuery = z.object({
  product: z.string().min(1).max(64).optional().openapi({ example: "my-product" }),
  mode: liveOrTestSchema.optional().openapi({ example: "live" }),
});

const publicLinksRoute = defineRoute({
  method: "get",
  path: "/v1/public/links",
  operationId: "publicLinks.get",
  policy: PUBLIC,
  request: { query: LinksQuery },
  responses: { 200: json(publicLinksV1Schema), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(publicLinksRoute, async (c) => {
    const url = new URL(c.req.url);
    const { product, mode } = c.req.valid("query");
    return c.json(await publicLinks(c.var.deps, url.host, siteHostOf(c), product, requestedModeOf(c, mode)), 200);
  });
}
