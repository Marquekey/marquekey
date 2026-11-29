import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { brandingV1Schema } from "@marquekey/contracts/public";
import { resolveLocale } from "@marquekey/i18n";
import { cors } from "hono/cors";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { sha256Hex } from "../infra/encoding.ts";
import { etagMatches } from "../infra/etag.ts";
import { requestedModeOf, STORE_MODE_HEADER, siteHostOf, siteRootOf } from "../infra/host-routing.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { publicBranding } from "./public-branding.service.ts";

const CACHE_SECONDS = 300;

const BrandingParams = z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) });
const BrandingQuery = z.object({
  mode: liveOrTestSchema.optional().openapi({ example: "live" }),
  locale: z.string().min(2).max(35).optional().openapi({ example: "en" }),
});

const publicBrandingRoute = defineRoute({
  method: "get",
  path: "/v1/public/products/{slug}/branding",
  operationId: "publicBranding.get",
  policy: PUBLIC,
  request: { params: BrandingParams, query: BrandingQuery },
  responses: {
    200: json(brandingV1Schema),
    304: { description: "The branding did not change" },
    ...problemResponses,
  },
});

const brandingCors = cors({
  origin: "*",
  allowMethods: ["GET", "HEAD", "OPTIONS"],
  allowHeaders: ["if-none-match", STORE_MODE_HEADER],
  exposeHeaders: ["etag"],
  maxAge: CACHE_SECONDS,
});

export function registerRoutes(app: App) {
  app.use("/v1/public/products/:slug/branding", brandingCors);
  app.openapi(publicBrandingRoute, async (c) => {
    const url = new URL(c.req.url);
    const { slug } = c.req.valid("param");
    const { mode, locale } = c.req.valid("query");
    const branding = await publicBranding(
      c.var.deps,
      `${url.origin}${siteRootOf(c)}`,
      siteHostOf(c),
      slug,
      requestedModeOf(c, mode),
      resolveLocale(locale) ?? undefined,
    );
    const etag = `"${await sha256Hex(JSON.stringify(branding))}"`;
    const headers = { etag, "cache-control": `public, max-age=${CACHE_SECONDS}`, vary: STORE_MODE_HEADER };
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304, headers);
    }
    return c.json(branding, 200, headers);
  });
}
