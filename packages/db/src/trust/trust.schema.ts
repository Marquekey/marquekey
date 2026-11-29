import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  compositePublicKeyCheck,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  prefixedPublicKeyCheck,
  productRef,
  publicKeyKid,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { kmsKeys } from "../enterprise/kms/kms.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ROOT_STATUSES = ["active", "retired", "compromised"] as const;
export type RootStatus = (typeof ROOT_STATUSES)[number];

export const ROOT_CUSTODIES = ["server", "root_app", "kms"] as const;
export type RootCustody = (typeof ROOT_CUSTODIES)[number];

export const ISSUER_KEY_STATUSES = ["pending", "active", "retired"] as const;
export type IssuerKeyStatus = (typeof ISSUER_KEY_STATUSES)[number];

export const roots = pgTable(
  "roots",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    publicKey: text("public_key").notNull(),
    kid: publicKeyKid("public_key", { prefixed: true }),
    status: text("status", { enum: ROOT_STATUSES }).notNull().default("active"),
    custody: text("custody", { enum: ROOT_CUSTODIES }).notNull(),
    privateKeyEnc: encrypted("private_key_enc"),
    kmsKeyId: text("kms_key_id"),
    backupDownloadedAt: tstz("backup_downloaded_at"),
    minVersion: text("min_version"),
    promotedAt: tstz("promoted_at"),
    certificatesUntil: tstz("certificates_until"),
    certifiedSubs: text("certified_subs").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.status, ROOT_STATUSES),
    isOneOf(t.custody, ROOT_CUSTODIES),
    encryptedCheck(t.privateKeyEnc),
    check("roots_server_custody", sql`${t.privateKeyEnc} is null or ${t.custody} = 'server'`),
    check(
      "roots_active_server_key",
      sql`${t.status} <> 'active' or ${t.custody} <> 'server' or ${t.privateKeyEnc} is not null`,
    ),
    check("roots_compromised_sealed", sql`${t.status} <> 'compromised' or ${t.privateKeyEnc} is null`),
    prefixedPublicKeyCheck(t.publicKey),
    unique("roots_kid_key").on(t.kid),
    check("roots_kms_custody", sql`(${t.custody} = 'kms') = (${t.kmsKeyId} is not null)`),
    tenantFk([t.vendorId, t.kmsKeyId], [kmsKeys.vendorId, kmsKeys.id]),
  ],
);

export const issuerKeys = pgTable(
  "issuer_keys",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kid: text("kid").notNull(),
    publicKey: text("public_key").notNull(),
    privateKeyEnc: encrypted("private_key_enc"),
    kmsKeyId: text("kms_key_id"),
    status: text("status", { enum: ISSUER_KEY_STATUSES }).notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "issuer_keys_pk", columns: [t.vendorId, t.productId, t.mode, t.kid] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.status, ISSUER_KEY_STATUSES),
    compositePublicKeyCheck(t.publicKey),
    encryptedCheck(t.privateKeyEnc),
    check("issuer_keys_one_custody", sql`num_nonnulls(${t.privateKeyEnc}, ${t.kmsKeyId}) = 1`),
    tenantFk([t.vendorId, t.kmsKeyId], [kmsKeys.vendorId, kmsKeys.id]),
    uniqueIndex("issuer_keys_one_active").on(t.vendorId, t.productId, t.mode).where(sql`${t.status} = 'active'`),
  ],
);

export const issuerCertificates = pgTable(
  "issuer_certificates",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kid: text("kid").notNull(),
    rootId: text("root_id").notNull(),
    token: text("token").notNull(),
    nbf: tstz("nbf").notNull(),
    exp: tstz("exp").notNull(),
    ceiling: jsonb("ceiling").$type<Record<string, unknown>>().notNull(),
    scheduled: boolean("scheduled").notNull().default(false),
    installedAt: tstz("installed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.kid],
      [issuerKeys.vendorId, issuerKeys.productId, issuerKeys.mode, issuerKeys.kid],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
    check("issuer_certificates_window", sql`${t.exp} > ${t.nbf}`),
    uniqueIndex("issuer_certificates_one_scheduled")
      .on(t.vendorId, t.productId, t.mode, t.kid)
      .where(sql`${t.scheduled}`),
  ],
);

export const revokedIssuers = pgTable(
  "revoked_issuers",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    rootId: text("root_id").notNull(),
    kid: text("kid").notNull(),
    revokedAt: tstz("revoked_at").notNull(),
  },
  (t) => [
    primaryKey({ name: "revoked_issuers_pk", columns: [t.vendorId, t.productId, t.mode, t.kid] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
  ],
);

export const revocationLists = pgTable(
  "revocation_lists",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    rootId: text("root_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    token: text("token").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "revocation_lists_pk", columns: [t.vendorId, t.productId, t.mode, t.rootId, t.seq] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
  ],
);
