import { sql } from "drizzle-orm";
import { check, index, type PgTableExtraConfigValue, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import {
  compositePublicKeyCheck,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tstz,
  vendorRef,
} from "../../columns.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { resellers } from "../../resellers/resellers.schema.ts";
import { roots } from "../../trust/trust.schema.ts";
import { users } from "../../users/users.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";
import { kmsKeys } from "../kms/kms.schema.ts";

export const RESELLER_ISSUER_STATUSES = ["pending", "active", "retired", "revoked"] as const;
export type ResellerIssuerStatus = (typeof RESELLER_ISSUER_STATUSES)[number];

export const RESELLER_MEMBER_ROLES = [
  "reseller_admin",
  "reseller_sales",
  "reseller_support",
  "reseller_viewer",
] as const;
export type ResellerMemberRole = (typeof RESELLER_MEMBER_ROLES)[number];

export const resellerIssuers = pgTable(
  "reseller_issuers",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: text("reseller_id").notNull(),
    kid: text("kid").notNull(),
    publicKey: text("public_key").notNull(),
    privateKeyEnc: encrypted("private_key_enc"),
    kmsKeyId: text("kms_key_id"),
    certificate: text("certificate"),
    cap: text("cap").array().notNull().default(sql`'{}'::text[]`),
    nbf: tstz("nbf"),
    exp: tstz("exp"),
    status: text("status", { enum: RESELLER_ISSUER_STATUSES }).notNull().default("pending"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "reseller_issuers_pk", columns: [t.vendorId, t.productId, t.mode, t.kid] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.status, RESELLER_ISSUER_STATUSES),
    compositePublicKeyCheck(t.publicKey),
    encryptedCheck(t.privateKeyEnc),
    tenantFk([t.vendorId, t.kmsKeyId], [kmsKeys.vendorId, kmsKeys.id]),
    check(
      "reseller_issuers_certified",
      sql`${t.status} = 'pending' or (${t.certificate} is not null and ${t.nbf} is not null and ${t.exp} is not null)`,
    ),
    check("reseller_issuers_window", sql`${t.exp} > ${t.nbf}`),
    index("reseller_issuers_reseller").on(t.resellerId),
  ],
);

export const resellerIssuerCertificates = pgTable(
  "reseller_issuer_certificates",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kid: text("kid").notNull(),
    rootId: text("root_id").notNull(),
    token: text("token").notNull(),
    nbf: tstz("nbf").notNull(),
    exp: tstz("exp").notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      name: "reseller_issuer_certificates_pk",
      columns: [t.vendorId, t.productId, t.mode, t.kid, t.rootId],
    }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.kid],
      [resellerIssuers.vendorId, resellerIssuers.productId, resellerIssuers.mode, resellerIssuers.kid],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
    check("reseller_issuer_certificates_window", sql`${t.exp} > ${t.nbf}`),
  ],
);

export const resellerMembers = pgTable(
  "reseller_members",
  {
    vendorId: vendorRef(),
    resellerId: text("reseller_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: RESELLER_MEMBER_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "reseller_members_pk", columns: [t.resellerId, t.userId] }),
    unique("reseller_members_vendor_reseller_user").on(t.vendorId, t.resellerId, t.userId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.resellerId], [resellers.vendorId, resellers.id]).onDelete("cascade"),
    isOneOf(t.role, RESELLER_MEMBER_ROLES),
    index("reseller_members_user").on(t.userId),
  ],
);
