import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { activations } from "../activations/activations.schema.ts";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  resellerScope,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { storeCustomers } from "../store-users/store-users.schema.ts";
import { issuerKeys } from "../trust/trust.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ARTIFACT_STATUSES = ["draft", "published", "yanked"] as const;
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number];

export const ARTIFACT_STORAGE_KINDS = ["local", "s3"] as const;
export type ArtifactStorageKind = (typeof ARTIFACT_STORAGE_KINDS)[number];

export const ARTIFACT_DOWNLOAD_VIAS = ["instance", "portal", "api", "public"] as const;
export type ArtifactDownloadVia = (typeof ARTIFACT_DOWNLOAD_VIAS)[number];

export const ARTIFACT_LICENSE_STATES = ["valid", "grace", "expired"] as const;
export type ArtifactLicenseState = (typeof ARTIFACT_LICENSE_STATES)[number];

export interface ArtifactAccess {
  states: ArtifactLicenseState[];
  plans: string[];
  features: string[];
  public: boolean;
  includeTrials: boolean;
  publishedBefore?: "contract_end";
}

export const ARTIFACT_SLUG_PATTERN = "^[a-z0-9][a-z0-9-]{0,39}$";
export const ARTIFACT_CHANNEL_PATTERN = "^[a-z0-9][a-z0-9-]{0,39}$";
export const ARTIFACT_VERSION_PATTERN = "^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$";
export const ARTIFACT_PLATFORM_PATTERN = "^[a-z0-9][a-z0-9_-]{0,31}$";

export const artifacts = pgTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    manifests: jsonb("manifests").$type<Record<string, string>>().notNull().default({}),
    manifestKid: text("manifest_kid"),
    manifestExpiresAt: tstz("manifest_expires_at"),
    manifestRenewAt: tstz("manifest_renew_at"),
    channel: text("channel").notNull(),
    version: text("version").notNull(),
    notesMd: text("notes_md").notNull().default(""),
    access: jsonb("access").$type<ArtifactAccess>().notNull(),
    status: text("status", { enum: ARTIFACT_STATUSES }).notNull().default("draft"),
    publishedAt: tstz("published_at"),
    yankedAt: tstz("yanked_at"),
    yankReason: text("yank_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.manifestKid],
      [issuerKeys.vendorId, issuerKeys.productId, issuerKeys.mode, issuerKeys.kid],
    ),
    isOneOf(t.status, ARTIFACT_STATUSES),
    matches(t.slug, ARTIFACT_SLUG_PATTERN),
    matches(t.channel, ARTIFACT_CHANNEL_PATTERN),
    matches(t.version, ARTIFACT_VERSION_PATTERN),
    uniqueIndex("artifacts_release").on(t.vendorId, t.productId, t.mode, t.channel, t.slug, t.version),
    index("artifacts_listing").on(t.vendorId, t.productId, t.mode, t.channel, t.slug),
    index("artifacts_manifest_due").on(t.status, t.manifestRenewAt),
    check("artifacts_published_at", sql`(${t.status} = 'draft') = (${t.publishedAt} is null)`),
    check("artifacts_yanked", sql`(${t.status} = 'yanked') = (${t.yankedAt} is not null)`),
    check("artifacts_yank_reason", sql`${t.yankReason} is null or ${t.status} = 'yanked'`),
  ],
);

export const artifactFiles = pgTable(
  "artifact_files",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    artifactId: text("artifact_id").notNull(),
    platform: text("platform").notNull(),
    resellerId: resellerRef(),
    resellerScope: resellerScope(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    storage: text("storage", { enum: ARTIFACT_STORAGE_KINDS }).notNull(),
    storageKey: text("storage_key").notNull(),
    uploadedAt: tstz("uploaded_at"),
    purgedAt: tstz("purged_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.artifactId],
      [artifacts.vendorId, artifacts.productId, artifacts.mode, artifacts.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.storage, ARTIFACT_STORAGE_KINDS),
    matches(t.platform, ARTIFACT_PLATFORM_PATTERN),
    sha256HexCheck(t.sha256),
    uniqueIndex("artifact_files_variant").on(t.artifactId, t.platform, t.resellerScope),
    uniqueIndex("artifact_files_storage_key").on(t.vendorId, t.storage, t.storageKey),
    check("artifact_files_size", sql`${t.size} > 0`),
    check(
      "artifact_files_storage_key_prefix",
      sql`starts_with(${t.storageKey}, ${t.mode} || '/' || ${t.productId} || '/')`,
    ),
  ],
);

export const artifactStorage = pgTable(
  "artifact_storage",
  {
    vendorId: vendorRef().primaryKey(),
    kind: text("kind", { enum: ARTIFACT_STORAGE_KINDS }).notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    credentialsEnc: encrypted("credentials_enc"),
    verifiedAt: tstz("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.kind, ARTIFACT_STORAGE_KINDS),
    encryptedCheck(t.credentialsEnc),
    check("artifact_storage_credentials", sql`(${t.kind} = 's3') = (${t.credentialsEnc} is not null)`),
  ],
);

export const artifactDownloads = pgTable(
  "artifact_downloads",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    artifactFileId: text("artifact_file_id").notNull(),
    licenseId: text("license_id"),
    activationId: text("activation_id"),
    storeCustomerId: text("store_customer_id"),
    via: text("via", { enum: ARTIFACT_DOWNLOAD_VIAS }).notNull(),
    ipTruncated: text("ip_truncated"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.artifactFileId],
      [artifactFiles.vendorId, artifactFiles.productId, artifactFiles.mode, artifactFiles.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.activationId],
      [activations.vendorId, activations.productId, activations.mode, activations.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.storeCustomerId],
      [storeCustomers.vendorId, storeCustomers.mode, storeCustomers.id],
    ),
    isOneOf(t.via, ARTIFACT_DOWNLOAD_VIAS),
    check("artifact_downloads_activation", sql`${t.activationId} is null or ${t.licenseId} is not null`),
    check("artifact_downloads_license", sql`${t.licenseId} is not null or ${t.via} in ('api', 'public')`),
    index("artifact_downloads_license_window").on(t.vendorId, t.productId, t.mode, t.licenseId, t.createdAt),
    index("artifact_downloads_created").on(t.vendorId, t.createdAt),
  ],
);
