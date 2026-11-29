import { z } from "@hono/zod-openapi";
import { INTERVALS } from "@marquekey/db/store-settings";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { siteHostOf } from "../infra/host-routing.ts";
import { body, defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import { storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import { StoreCatalogSchema, StoreProductsSchema, storeCatalog, storeProducts } from "./store.catalog.ts";
import { type QuoteInput, quote, storeScopeOfHost, storeScopeOfPrincipal } from "./store.quote.ts";
import { QuoteFields } from "./store.schemas.ts";

const AMOUNT = z.number().int().min(0);

const QuoteInputSchema = z.strictObject(QuoteFields).openapi("StoreQuoteInput", {
  example: {
    storePlanId: "spl_01J...",
    interval: "P1Y",
    instances: 1,
    addons: [],
    offline: false,
  },
});

const VendorQuoteInputSchema = z
  .strictObject({ productId: idSchema(), ...QuoteFields })
  .openapi("StorePlanQuoteInput", {
    example: {
      productId: "prod_01J...",
      storePlanId: "spl_01J...",
      interval: "P1Y",
      instances: 1,
      addons: [],
      offline: false,
    },
  });

const Common = {
  currency: z.string(),
  model: z.enum(["plans", "calculator"]),
  storePlanId: z.string().nullable(),
  amount: AMOUNT,
};

const Quote = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("subscription"),
      ...Common,
      interval: z.enum(INTERVALS),
      months: z.number().int(),
      discountPercent: z.number().int(),
      base: AMOUNT,
      addonsBase: AMOUNT,
      perInstance: AMOUNT,
      supportLevel: z.string().nullable(),
      supportPerMonth: AMOUNT,
      perMonth: AMOUNT,
      unitAmount: AMOUNT,
      supportAmount: AMOUNT,
    }),
    z.object({
      kind: z.literal("perpetual"),
      ...Common,
      onceAmount: AMOUNT,
      includedInstances: z.number().int(),
      extraInstances: z.number().int(),
      instancesAmount: AMOUNT,
      addonsAmount: AMOUNT,
    }),
  ])
  .openapi("StoreQuote");

const storeQuote = defineRoute({
  method: "post",
  path: "/v1/store/{slug}/quote",
  operationId: "store.quote",
  policy: PUBLIC,
  request: {
    params: z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) }),
    ...body(QuoteInputSchema),
  },
  responses: { 200: json(Quote), ...problemResponses },
});

const SlugParam = z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) });

const storeCatalogRoute = defineRoute({
  method: "get",
  path: "/v1/store/{slug}/catalog",
  operationId: "store.catalog",
  policy: PUBLIC,
  request: { params: SlugParam },
  responses: { 200: json(StoreCatalogSchema), ...problemResponses },
});

const storeProductsRoute = defineRoute({
  method: "get",
  path: "/v1/store/products",
  operationId: "store.products",
  policy: PUBLIC,
  responses: { 200: json(StoreProductsSchema), ...problemResponses },
});

const vendorQuote = defineRoute({
  method: "post",
  path: "/v1/store-plans/quote",
  operationId: "storePlans.quote",
  policy: requireCredential,
  request: body(VendorQuoteInputSchema),
  responses: { 200: json(Quote), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(storeQuote, async (c) => {
    const scope = await storeScopeOfHost(c.var.deps, siteHostOf(c), c.req.valid("param").slug, storeAccessOf(c).mode);
    return c.json(await quote(c.var.deps.db, scope, c.req.valid("json") as QuoteInput), 200);
  });
  app.openapi(storeCatalogRoute, async (c) =>
    c.json(
      await storeCatalog(c.var.deps, siteHostOf(c), c.req.valid("param").slug, storeAccessOf(c).mode, c.var.locale),
      200,
    ),
  );
  app.openapi(storeProductsRoute, async (c) =>
    c.json(await storeProducts(c.var.deps, siteHostOf(c), storeAccessOf(c).mode), 200),
  );
  app.openapi(vendorQuote, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    const scope = await storeScopeOfPrincipal(c.var.deps, currentPrincipal(c), productId);
    return c.json(await quote(c.var.deps.db, scope, input as QuoteInput), 200);
  });
}
