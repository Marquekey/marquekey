import { z } from "zod";
import { jwsSchema, positiveIntegerSchema } from "../instance/common.ts";
import {
  COMPOSITE_PUBLIC_KEY_PATTERN,
  featureKeySchema,
  KEY_MAX_BYTES,
  LIVE_OR_TEST_MODES,
  limitKeySchema,
  liveOrTestSchema,
  prefixedIdSchema,
  timestampSchema,
} from "../primitives.ts";
import { displayNameSchema, languageTagSchema, localizedLabelsSchema, publicSlugSchema } from "./common.ts";

export const PRODUCT_PACKAGE_V1 = "productPackage.v1";
export const PRODUCT_PACKAGE_FORMAT = 1;
const MAX_ROOTS = 8;
const UNIT_MAX_LENGTH = 32;
const MIN_VERSION_MAX_LENGTH = 64;

const rootPublicKeySchema = z
  .string()
  .regex(new RegExp(`^mk_pub_(${LIVE_OR_TEST_MODES.join("|")})_${COMPOSITE_PUBLIC_KEY_PATTERN}$`));

export const productPackageV1Schema = z.object({
  v: z.literal(PRODUCT_PACKAGE_FORMAT),
  productId: prefixedIdSchema("prod_"),
  slug: publicSlugSchema,
  name: displayNameSchema,
  defaultLocale: languageTagSchema,
  mode: liveOrTestSchema,
  generatedAt: timestampSchema,
  catalog: z.object({
    v: positiveIntegerSchema,
    product: publicSlugSchema.optional(),
    features: z.array(
      z.object({
        code: featureKeySchema,
        labels: localizedLabelsSchema.optional(),
        sellable: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
    ),
    limits: z.array(
      z.object({
        code: limitKeySchema,
        featureCode: featureKeySchema.nullable().optional(),
        unit: z.string().min(1).max(UNIT_MAX_LENGTH).nullable().optional(),
        labels: localizedLabelsSchema.optional(),
        archived: z.boolean().optional(),
      }),
    ),
    metadataSchema: z.record(z.string(), z.unknown()).nullable().optional(),
    msv: positiveIntegerSchema.nullable().optional(),
  }),
  roots: z
    .array(
      z.object({
        publicKey: rootPublicKeySchema,
        kid: z.string().min(1).max(KEY_MAX_BYTES),
        revocation: jwsSchema.nullable(),
        status: z.enum(["active", "retired"]).optional(),
        minVersion: z.string().max(MIN_VERSION_MAX_LENGTH).nullable().optional(),
        certificatesUntil: timestampSchema.nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_ROOTS),
});
export type ProductPackageV1 = z.infer<typeof productPackageV1Schema>;
