import { sql } from "drizzle-orm";
import { check, integer, jsonb, type PgTableExtraConfigValue, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import {
  bytea,
  compositePublicKeyCheck,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../../columns.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { resellers } from "../../resellers/resellers.schema.ts";
import { roots } from "../../trust/trust.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";
import { kmsKeys } from "../kms/kms.schema.ts";

export const DISTRIBUTION_ISSUER_CUSTODIES = ["server", "root_app", "kms"] as const;
export type DistributionIssuerCustody = (typeof DISTRIBUTION_ISSUER_CUSTODIES)[number];

export const DISTRIBUTION_ISSUER_STATUSES = ["pending", "active", "retired", "revoked"] as const;
export type DistributionIssuerStatus = (typeof DISTRIBUTION_ISSUER_STATUSES)[number];

export const distributionIssuers = pgTable(
  "distribution_issuers",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kid: text("kid").notNull(),
    publicKey: text("public_key").notNull(),
    privateKeyEnc: encrypted("private_key_enc"),
    kmsKeyId: text("kms_key_id"),
    custody: text("custody", { enum: DISTRIBUTION_ISSUER_CUSTODIES }).notNull(),
    certificate: text("certificate"),
    exp: tstz("exp"),
    status: text("status", { enum: DISTRIBUTION_ISSUER_STATUSES }).notNull().default("pending"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "distribution_issuers_pk", columns: [t.vendorId, t.productId, t.mode, t.kid] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.kmsKeyId], [kmsKeys.vendorId, kmsKeys.id]),
    isOneOf(t.custody, DISTRIBUTION_ISSUER_CUSTODIES),
    isOneOf(t.status, DISTRIBUTION_ISSUER_STATUSES),
    compositePublicKeyCheck(t.publicKey),
    encryptedCheck(t.privateKeyEnc),
    check("distribution_issuers_server_custody", sql`${t.privateKeyEnc} is null or ${t.custody} = 'server'`),
    check("distribution_issuers_kms_custody", sql`(${t.custody} = 'kms') = (${t.kmsKeyId} is not null)`),
    check(
      "distribution_issuers_certified",
      sql`${t.status} = 'pending' or (${t.certificate} is not null and ${t.exp} is not null)`,
    ),
  ],
);

export const distributionIssuerCertificates = pgTable(
  "distribution_issuer_certificates",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kid: text("kid").notNull(),
    rootId: text("root_id").notNull(),
    token: text("token").notNull(),
    exp: tstz("exp").notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      name: "distribution_issuer_certificates_pk",
      columns: [t.vendorId, t.productId, t.mode, t.kid, t.rootId],
    }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.kid],
      [distributionIssuers.vendorId, distributionIssuers.productId, distributionIssuers.mode, distributionIssuers.kid],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
  ],
);

export const distributionBrandSchemas = pgTable(
  "distribution_brand_schemas",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    version: integer("version").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull(),
    assetSlots: jsonb("asset_slots").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "distribution_brand_schemas_pk", columns: [t.vendorId, t.productId, t.version] }),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    check("distribution_brand_schemas_version", sql`${t.version} >= 1`),
  ],
);

export const distributionBrands = pgTable(
  "distribution_brands",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    name: text("name").notNull(),
    currentVersion: integer("current_version").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    check("distribution_brands_current_version", sql`${t.currentVersion} >= 1`),
  ],
);

export const distributionBrandVersions = pgTable(
  "distribution_brand_versions",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    distributionBrandId: text("distribution_brand_id").notNull(),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    brand: jsonb("brand").$type<Record<string, unknown>>().notNull(),
    assets: jsonb("assets").$type<Record<string, string>>().notNull(),
    token: text("token"),
    signedAt: tstz("signed_at"),
    exp: tstz("exp"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "distribution_brand_versions_pk", columns: [t.distributionBrandId, t.version] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.distributionBrandId],
      [distributionBrands.vendorId, distributionBrands.productId, distributionBrands.mode, distributionBrands.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.schemaVersion],
      [distributionBrandSchemas.vendorId, distributionBrandSchemas.productId, distributionBrandSchemas.version],
    ),
    check("distribution_brand_versions_version", sql`${t.version} >= 1`),
    check(
      "distribution_brand_versions_signed",
      sql`(${t.token} is null) = (${t.signedAt} is null) and (${t.token} is null) = (${t.exp} is null)`,
    ),
  ],
);

export const distributionBrandAssets = pgTable(
  "distribution_brand_assets",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    distributionBrandId: text("distribution_brand_id").notNull(),
    sha256: sha256Hex("sha256").notNull(),
    contentType: text("content_type").notNull(),
    bytes: bytea("bytes").notNull(),
    size: integer("size").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "distribution_brand_assets_pk", columns: [t.distributionBrandId, t.sha256] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.distributionBrandId],
      [distributionBrands.vendorId, distributionBrands.productId, distributionBrands.mode, distributionBrands.id],
    ),
    sha256HexCheck(t.sha256),
    check("distribution_brand_assets_size", sql`${t.size} = octet_length(${t.bytes})`),
  ],
);
