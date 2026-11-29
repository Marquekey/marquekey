import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { catalogV1Schema } from "@marquekey/contracts/public";
import { resolveLocale } from "@marquekey/i18n";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { sha256Hex } from "../infra/encoding.ts";
import { etagMatches } from "../infra/etag.ts";
import { requestedModeOf, siteHostOf } from "../infra/host-routing.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { publicCatalog } from "./public-catalog.service.ts";

const CACHE_SECONDS = 300;

const CatalogParams = z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) });
const CatalogQuery = z.object({
  mode: liveOrTestSchema.optional().openapi({ example: "live" }),
  locale: z.string().min(2).max(35).optional().openapi({ example: "en" }),
});

const publicCatalogRoute = defineRoute({
  method: "get",
  path: "/v1/public/products/{slug}/catalog",
  operationId: "publicCatalog.get",
  policy: PUBLIC,
  request: { params: CatalogParams, query: CatalogQuery },
  responses: {
    200: json(catalogV1Schema),
    304: { description: "The catalog did not change" },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(publicCatalogRoute, async (c) => {
    const url = new URL(c.req.url);
    const { slug } = c.req.valid("param");
    const { mode, locale } = c.req.valid("query");
    const catalog = await publicCatalog(
      c.var.deps,
      url.host,
      siteHostOf(c),
      slug,
      requestedModeOf(c, mode),
      resolveLocale(locale) ?? c.var.locale,
    );
    const etag = `"${await sha256Hex(JSON.stringify(catalog))}"`;
    const headers = { etag, "cache-control": `public, max-age=${CACHE_SECONDS}` };
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304, headers);
    }
    return c.json(catalog, 200, headers);
  });
}
