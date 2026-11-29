import { z } from "@hono/zod-openapi";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { idSchema } from "../../infra/http.ts";

export type AssetSlot = "logo_light" | "logo_dark" | "favicon" | "font";

const ASSET_TYPES = ["svg", "png", "ico", "woff2"] as const;
const ASSET_DATA_MAX_CHARS = 2_800_000;
const NAME_MAX_LENGTH = 120;
const BYTES_CEILING = 2_097_152;
const DIMENSION_CEILING = 4_096;

const AssetSlotDefinition = z.strictObject({
  required: z.boolean().default(false),
  types: z.array(z.enum(ASSET_TYPES)).min(1).max(ASSET_TYPES.length),
  maxBytes: z.number().int().positive().max(BYTES_CEILING).nullable().default(null),
  maxWidth: z.number().int().positive().max(DIMENSION_CEILING).nullable().default(null),
  maxHeight: z.number().int().positive().max(DIMENSION_CEILING).nullable().default(null),
});

export const AssetSlots = z.strictObject({
  logo_light: AssetSlotDefinition.optional(),
  logo_dark: AssetSlotDefinition.optional(),
  favicon: AssetSlotDefinition.optional(),
  font: AssetSlotDefinition.optional(),
});
export type AssetSlots = z.infer<typeof AssetSlots>;

const JsonObject = z.record(z.string(), z.unknown());

export const SchemaCreate = z
  .strictObject({ productId: idSchema(), schema: JsonObject, assetSlots: AssetSlots.default({}) })
  .openapi("DistributionSchemaCreate", {
    example: {
      productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
      schema: { type: "object", required: ["productName"], properties: { productName: { type: "string" } } },
      assetSlots: { logo_light: { required: true, types: ["svg", "png"] } },
    },
  });

export const DistributionSchema = z
  .object({
    productId: z.string(),
    version: z.number().int(),
    schema: JsonObject,
    assetSlots: AssetSlots,
    createdAt: z.string(),
  })
  .openapi("DistributionSchema");

export const IssuerCreate = z
  .strictObject({ productId: idSchema(), certificate: z.string().min(1).max(FORMAT_LIMITS.jwsBytes).optional() })
  .openapi("DistributionIssuerCreate", { example: { productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" } });

export const DistributionIssuer = z
  .object({
    kid: z.string(),
    productId: z.string(),
    mode: z.string(),
    publicKey: z.string(),
    custody: z.enum(["server", "root_app", "kms"]),
    status: z.enum(["pending", "active", "retired", "revoked"]),
    exp: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("DistributionIssuer");

export const KidParam = z.object({ kid: idSchema() });

export const ProductQuery = z.object({ productId: idSchema() });

const VersionNumber = z.coerce.number().int().positive();

export const VersionWindow = z.object({
  before: VersionNumber.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const AssetUpload = z.strictObject({ data: z.string().min(1).max(ASSET_DATA_MAX_CHARS) });

const AssetUploads = z.strictObject({
  logo_light: AssetUpload.nullable().optional(),
  logo_dark: AssetUpload.nullable().optional(),
  favicon: AssetUpload.nullable().optional(),
  font: AssetUpload.nullable().optional(),
});
export type AssetUploads = z.infer<typeof AssetUploads>;

const BrandName = z.string().trim().min(1).max(NAME_MAX_LENGTH);

export const BrandCreate = z
  .strictObject({
    productId: idSchema(),
    resellerId: idSchema().nullable().default(null),
    name: BrandName,
    brand: JsonObject,
    assets: AssetUploads.default({}),
  })
  .openapi("DistributionBrandCreate", {
    example: {
      productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
      name: "Acme Cloud",
      brand: { productName: "Acme Cloud" },
    },
  });

export const BrandPatch = z
  .strictObject({ name: BrandName.optional(), brand: JsonObject.optional(), assets: AssetUploads.optional() })
  .openapi("DistributionBrandPatch");

export const BrandVersion = z
  .object({
    brandId: z.string(),
    version: z.number().int(),
    schemaVersion: z.number().int(),
    brand: JsonObject,
    assets: z.record(z.string(), z.string()),
    isSigned: z.boolean(),
    signedAt: z.string().nullable(),
    exp: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("DistributionBrandVersion");

export const DistributionBrand = z
  .object({
    id: z.string(),
    productId: z.string(),
    mode: z.string(),
    resellerId: z.string().nullable(),
    name: z.string(),
    currentVersion: z.number().int(),
    createdAt: z.string(),
    current: BrandVersion,
  })
  .openapi("DistributionBrand");

export const BrandVersions = z.object({ data: z.array(BrandVersion), nextBefore: z.number().int().nullable() });

export const BrandSign = z
  .strictObject({
    expiresAt: z.iso.datetime().optional(),
    document: z.string().min(1).max(FORMAT_LIMITS.jwsBytes).optional(),
  })
  .openapi("DistributionBrandSign");

export const SignedBrand = z
  .object({
    brandId: z.string(),
    version: z.number().int(),
    issuer: z.string(),
    bundle: z.string(),
    expiresAt: z.string(),
    assets: z.array(z.object({ kind: z.string(), path: z.string(), sha256: z.string() })),
  })
  .openapi("DistributionSignedBrand");

export const BrandRestoreParams = z.object({
  id: idSchema(),
  version: z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/)
    .openapi({ example: "1" }),
});

export const BundleQuery = z.object({ version: VersionNumber.optional() });
