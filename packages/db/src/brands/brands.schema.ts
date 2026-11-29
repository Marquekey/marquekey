import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  bytea,
  createdAt,
  isOneOf,
  matches,
  resellerRef,
  SHA256_HEX_PATTERN,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { HOSTNAME_PATTERN } from "../domains/domains.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const BRAND_ASSET_KINDS = ["logo_light", "logo_dark", "favicon", "font_woff2"] as const;
export type BrandAssetKind = (typeof BRAND_ASSET_KINDS)[number];

export const BRAND_ASSET_CONTENT_TYPES = ["image/svg+xml", "image/png", "image/x-icon", "font/woff2"] as const;
export type BrandAssetContentType = (typeof BRAND_ASSET_CONTENT_TYPES)[number];

export const BRAND_SCHEMES = ["light", "dark"] as const;
export type BrandScheme = (typeof BRAND_SCHEMES)[number];

export const BRAND_DOMAIN_PURPOSES = ["store", "portal", "email"] as const;
export type BrandDomainPurpose = (typeof BRAND_DOMAIN_PURPOSES)[number];

export const BRAND_DOMAIN_SOURCES = ["dns", "installer"] as const;
export type BrandDomainSource = (typeof BRAND_DOMAIN_SOURCES)[number];

export const BRAND_DOMAIN_STATUSES = ["pending", "verified", "failing", "failed"] as const;
export type BrandDomainStatus = (typeof BRAND_DOMAIN_STATUSES)[number];

export type BrandColors = Record<BrandScheme, Record<string, string>>;

export const brands = pgTable(
  "brands",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    resellerId: resellerRef(),
    name: text("name").notNull(),
    colors: jsonb("colors").$type<BrandColors>().notNull(),
    font: text("font"),
    radius: integer("radius").notNull().default(8),
    supportEmail: text("support_email"),
    supportUrl: text("support_url"),
    termsUrl: text("terms_url"),
    privacyUrl: text("privacy_url"),
    legalName: text("legal_name"),
    isDefault: boolean("default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.resellerId], [resellers.vendorId, resellers.id]),
    check("brands_radius", sql`${t.radius} >= 0`),
    uniqueIndex("brands_one_default").on(t.vendorId).where(sql`${t.isDefault} and ${t.resellerId} is null`),
  ],
);

export const brandAssets = pgTable(
  "brand_assets",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    brandId: text("brand_id").notNull(),
    kind: text("kind", { enum: BRAND_ASSET_KINDS }).notNull(),
    contentType: text("content_type", { enum: BRAND_ASSET_CONTENT_TYPES }).notNull(),
    bytes: bytea("bytes").notNull(),
    sha256: text("sha256").notNull(),
    size: integer("size").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.brandId], [brands.vendorId, brands.id]).onDelete("cascade"),
    unique("brand_assets_brand_kind").on(t.brandId, t.kind),
    isOneOf(t.kind, BRAND_ASSET_KINDS),
    isOneOf(t.contentType, BRAND_ASSET_CONTENT_TYPES),
    matches(t.sha256, SHA256_HEX_PATTERN),
    check("brand_assets_size", sql`${t.size} = octet_length(${t.bytes})`),
  ],
);

export const brandPaletteTokens = pgTable(
  "brand_palette_tokens",
  {
    vendorId: vendorRef(),
    brandId: text("brand_id").notNull(),
    scheme: text("scheme", { enum: BRAND_SCHEMES }).notNull(),
    token: text("token").notNull(),
    value: text("value").notNull(),
  },
  (t) => [
    primaryKey({ name: "brand_palette_tokens_pk", columns: [t.brandId, t.scheme, t.token] }),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.brandId], [brands.vendorId, brands.id]).onDelete("cascade"),
    isOneOf(t.scheme, BRAND_SCHEMES),
  ],
);

export const brandDomains = pgTable(
  "brand_domains",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    brandId: text("brand_id").notNull(),
    resellerId: resellerRef(),
    host: text("host").notNull(),
    purpose: text("purpose", { enum: BRAND_DOMAIN_PURPOSES }).notNull(),
    source: text("source", { enum: BRAND_DOMAIN_SOURCES }).notNull(),
    verificationToken: text("verification_token").notNull().unique("brand_domains_verification_token_key"),
    verifiedAt: tstz("verified_at"),
    lastCheckedAt: tstz("last_checked_at"),
    status: text("status", { enum: BRAND_DOMAIN_STATUSES }).notNull().default("pending"),
    graceUntil: tstz("grace_until"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.brandId], [brands.vendorId, brands.id]),
    tenantFk([t.vendorId, t.resellerId], [resellers.vendorId, resellers.id]),
    unique("brand_domains_brand_purpose").on(t.brandId, t.purpose),
    uniqueIndex("brand_domains_held_host").on(t.host).where(sql`${t.status} in ('verified', 'failing')`),
    index("brand_domains_host").on(t.host),
    isOneOf(t.purpose, BRAND_DOMAIN_PURPOSES),
    isOneOf(t.source, BRAND_DOMAIN_SOURCES),
    isOneOf(t.status, BRAND_DOMAIN_STATUSES),
    matches(t.host, HOSTNAME_PATTERN),
    check("brand_domains_installer_verified", sql`${t.source} <> 'installer' or ${t.verifiedAt} is not null`),
    check(
      "brand_domains_verified_status",
      sql`${t.status} not in ('verified', 'failing') or ${t.verifiedAt} is not null`,
    ),
    check("brand_domains_grace", sql`(${t.status} = 'failing') = (${t.graceUntil} is not null)`),
  ],
);
