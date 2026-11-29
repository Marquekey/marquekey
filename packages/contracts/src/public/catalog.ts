import { z } from "zod";
import { positiveIntegerSchema } from "../instance/common.ts";
import {
  amountSchema,
  currencySchema,
  featureKeySchema,
  limitKeySchema,
  limitValueSchema,
  nonNegativeSafeIntegerSchema,
  prefixedIdSchema,
} from "../primitives.ts";
import { displayNameSchema, displayTextSchema, publicSlugSchema, publicUrlSchema } from "./common.ts";

export const CATALOG_V1 = "catalog.v1";
const PERCENT_MAX = 100;

const catalogIntervalSchema = z.enum(["P1M", "P3M", "P6M", "P1Y"]);

export const catalogV1Schema = z.object({
  schema: z.literal(CATALOG_V1),
  product: z.object({ slug: publicSlugSchema, name: displayNameSchema }),
  currency: currencySchema,
  intervals: z.array(
    z.object({
      key: catalogIntervalSchema,
      months: positiveIntegerSchema,
      discountPercent: nonNegativeSafeIntegerSchema.max(PERCENT_MAX),
    }),
  ),
  plans: z.array(
    z.object({
      slug: publicSlugSchema,
      name: displayNameSchema,
      description: displayTextSchema.nullable(),
      features: z.array(z.object({ key: featureKeySchema, label: displayNameSchema })),
      limits: z.array(z.object({ key: limitKeySchema, label: displayNameSchema, value: limitValueSchema.nullable() })),
      prices: z.partialRecord(catalogIntervalSchema, amountSchema.nullable()),
      oncePrice: amountSchema.nullable().optional(),
      includedSupportLevel: publicSlugSchema.nullable(),
      contactSalesOnly: z.boolean(),
      buyUrl: publicUrlSchema.nullable(),
    }),
  ),
  addons: z.array(
    z.object({
      id: prefixedIdSchema("add_"),
      kind: z.enum(["limit", "instances", "support"]),
      label: displayNameSchema,
      limitKey: limitKeySchema.nullable(),
      unitMonthly: amountSchema.nullable(),
      unitOnce: amountSchema.nullable(),
      maxUnits: positiveIntegerSchema,
      requiresFeature: featureKeySchema.nullable(),
    }),
  ),
  supportLevels: z.array(
    z.object({
      key: publicSlugSchema,
      rank: nonNegativeSafeIntegerSchema,
      name: displayNameSchema,
      channels: z.array(displayNameSchema),
      responseTime: displayNameSchema.nullable(),
      includes: z.array(displayTextSchema),
      monthlyAmount: amountSchema.nullable(),
    }),
  ),
});
export type CatalogV1 = z.infer<typeof catalogV1Schema>;
