import { z } from "@hono/zod-openapi";
import { CURRENCY_PATTERN, isStripeCurrency, PRICING_MODELS } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { idSchema } from "../infra/http.ts";
import { StoreIntervalsSchema } from "../prices/prices.intervals.ts";

export const StoreSettingsInput = z
  .strictObject({
    storeEnabled: z.boolean().optional(),
    checkoutEnabled: z.boolean().optional(),
    trialsEnabled: z.boolean().optional(),
    portalEnabled: z.boolean().optional(),
    portalOfflineEnabled: z.boolean().optional(),
    portalDownloadsEnabled: z.boolean().optional(),
    contactSalesEnabled: z.boolean().optional(),
    paymentLinksEnabled: z.boolean().optional(),
    contactSales: z
      .strictObject({
        emails: z.array(z.email().max(320)).default([]),
        chatIntegrationIds: z.array(idSchema()).max(50).default([]),
      })
      .optional(),
    trial: z.strictObject({ days: z.number().int().nullable() }).optional(),
    deepLinkScheme: z.string().max(32).nullable().optional(),
    instancesMax: z.number().int().nullable().optional(),
    renewalMarginDays: z.number().int().nullable().optional(),
    dunningSuspendAfterDays: z.number().int().nullable().optional(),
    currency: z
      .string()
      .regex(new RegExp(CURRENCY_PATTERN))
      .refine(isStripeCurrency, defineMessage("unsupported currency").id)
      .optional(),
    pricingModels: z.array(z.enum(PRICING_MODELS)).min(1).max(PRICING_MODELS.length).optional(),
    intervals: StoreIntervalsSchema.optional(),
    allFeaturesMonthly: z.number().int().min(0).nullable().optional(),
    confirmStripeEmails: z.boolean().optional(),
  })
  .openapi("StoreSettingsInput", { example: { portalEnabled: true } });
export type StoreSettingsInput = z.infer<typeof StoreSettingsInput>;
