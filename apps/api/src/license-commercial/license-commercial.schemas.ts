import { z } from "@hono/zod-openapi";
import { LICENSE_CHANNELS } from "@marquekey/db/license-commercial";
import { INTERVALS } from "@marquekey/db/store-settings";

const CODE = z.string().min(1).max(64);
const AMOUNT = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const LicenseCommercialInput = z
  .strictObject({
    supportLevel: z
      .string()
      .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
      .optional(),
    priceAmount: AMOUNT.nullable().optional(),
    currency: z
      .string()
      .regex(/^[a-z]{3}$/)
      .optional(),
    interval: z.enum(INTERVALS).nullable().optional(),
    supportAmount: AMOUNT.optional(),
    addons: z
      .strictObject({ limit: z.record(CODE, z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).optional() })
      .optional(),
  })
  .openapi("LicenseCommercialInput", {
    example: { priceAmount: 120000, currency: "usd", interval: "P1Y", supportAmount: 0, addons: { limit: {} } },
  });

export const LicenseCommercial = z
  .object({
    licenseId: z.string(),
    channel: z.enum(LICENSE_CHANNELS),
    providerId: z.string().nullable(),
    supportLevel: z.string(),
    priceAmount: z.number().int().nullable(),
    currency: z.string(),
    interval: z.enum(INTERVALS).nullable(),
    supportAmount: z.number().int(),
    addons: z.object({ limit: z.record(z.string(), z.number().int()), instances: z.number().int().optional() }),
    storePlanId: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("LicenseCommercial");
