import { z } from "@hono/zod-openapi";
import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { SALE_MODES } from "@marquekey/db/products";
import { INTERVALS, PRICING_MODELS } from "@marquekey/db/store-settings";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import { StoreSettingsInput } from "./store-settings.schemas.ts";
import { applySaleMode, getStoreSettings, MISSING, SWITCHES, updateStoreSettings } from "./store-settings.service.ts";

const ProductParam = z.object({ productId: idSchema() });
const SaleModeParam = z.object({ id: idSchema() });

const StoreSettings = z
  .object({
    productId: z.string(),
    mode: z.enum(LIVE_OR_TEST_MODES),
    saleMode: z.enum(SALE_MODES),
    storeEnabled: z.boolean(),
    checkoutEnabled: z.boolean(),
    trialsEnabled: z.boolean(),
    portalEnabled: z.boolean(),
    portalOfflineEnabled: z.boolean(),
    portalDownloadsEnabled: z.boolean(),
    contactSalesEnabled: z.boolean(),
    paymentLinksEnabled: z.boolean(),
    pricingModels: z.array(z.enum(PRICING_MODELS)),
    currency: z.string(),
    intervals: z.array(z.object({ interval: z.enum(INTERVALS), discountPercent: z.number(), enabled: z.boolean() })),
    allFeaturesMonthly: z.number().nullable(),
    instancesMax: z.number().nullable(),
    renewalMarginDays: z.number().nullable(),
    dunningSuspendAfterDays: z.number().nullable(),
    contactSales: z.object({ emails: z.array(z.string()), chatIntegrationIds: z.array(z.string()) }),
    trial: z.object({ days: z.number().nullable() }),
    deepLinkScheme: z.string().nullable(),
    updatedAt: z.string(),
  })
  .openapi("StoreSettings");

const get = defineRoute({
  method: "get",
  path: "/v1/store-settings/{productId}",
  operationId: "storeSettings.get",
  policy: requireCredential,
  request: { params: ProductParam },
  responses: { 200: json(StoreSettings), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/store-settings/{productId}",
  operationId: "storeSettings.update",
  policy: requireCredential,
  request: {
    params: ProductParam,
    ...body(StoreSettingsInput),
  },
  responses: { 200: json(StoreSettings), ...problemResponses },
});

const Skipped = z.object({ switch: z.enum(SWITCHES), missing: z.array(z.enum(MISSING)) });

const saleMode = defineRoute({
  method: "post",
  path: "/v1/products/{id}/sale-mode",
  operationId: "storeSettings.saleMode",
  policy: requireCredential,
  request: {
    params: SaleModeParam,
    ...body(
      z
        .strictObject({ saleMode: z.enum(SALE_MODES), confirmStripeEmails: z.boolean().optional() })
        .openapi("SaleModeInput", { example: { saleMode: "hybrid" } }),
    ),
  },
  responses: {
    200: json(z.object({ settings: StoreSettings, skipped: z.array(Skipped) }).openapi("SaleModeResult")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) =>
    c.json(await getStoreSettings(c.var.deps, currentPrincipal(c), c.req.valid("param").productId), 200),
  );
  app.openapi(update, async (c) =>
    c.json(
      await updateStoreSettings(c.var.deps, currentPrincipal(c), c.req.valid("param").productId, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(saleMode, async (c) => {
    const input = c.req.valid("json");
    return c.json(
      await applySaleMode(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        input.saleMode,
        input.confirmStripeEmails === true,
      ),
      200,
    );
  });
}
