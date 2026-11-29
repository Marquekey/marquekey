import { LICENSE_STATUSES, LICENSE_SUSPENSION_REASONS } from "@marquekey/contracts/enums";
import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { activations } from "../activations/activations.schema.ts";
import {
  bothOrNeither,
  createdAt,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  resellerScope,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { customers } from "../customers/customers.schema.ts";
import { LICENSE_TERMS, plans } from "../plans/plans.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { millisecondKey } from "../sort-key.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const LICENSE_KEY_STATUSES = ["current", "rotated"] as const;
export type LicenseKeyStatus = (typeof LICENSE_KEY_STATUSES)[number];

export type OverLimit = { limit: string; used: number; max: number }[];

export const licenses = pgTable(
  "licenses",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    resellerScope: resellerScope(),
    customerId: text("customer_id").notNull(),
    planId: text("plan_id").notNull(),
    status: text("status", { enum: LICENSE_STATUSES }).notNull(),
    suspensionReason: text("suspension_reason", { enum: LICENSE_SUSPENSION_REASONS }),
    term: text("term", { enum: LICENSE_TERMS }).notNull(),
    contractEndsAt: tstz("contract_ends_at"),
    paidThroughAt: tstz("paid_through_at"),
    scheduledMaxActivations: integer("scheduled_max_activations"),
    revision: integer("revision").notNull().default(1),
    overLimit: jsonb("over_limit").$type<OverLimit>(),
    overLimitSince: tstz("over_limit_since"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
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
      [t.vendorId, t.productId, t.mode, t.resellerScope, t.planId],
      [plans.vendorId, plans.productId, plans.mode, plans.resellerScope, plans.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.resellerScope, t.customerId],
      [customers.vendorId, customers.mode, customers.resellerScope, customers.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.status, LICENSE_STATUSES),
    isOneOf(t.suspensionReason, LICENSE_SUSPENSION_REASONS),
    isOneOf(t.term, LICENSE_TERMS),
    check("licenses_suspension_reason", sql`(${t.status} = 'suspended') = (${t.suspensionReason} is not null)`),
    check("licenses_contract_end_by_term", sql`(${t.contractEndsAt} is null) = (${t.term} = 'perpetual')`),
    check("licenses_paid_through_subscription", sql`${t.paidThroughAt} is null or ${t.term} = 'subscription'`),
    check(
      "licenses_scheduled_max_activations",
      sql`${t.scheduledMaxActivations} is null or ${t.scheduledMaxActivations} >= 1`,
    ),
    check("licenses_revision", sql`${t.revision} >= 1`),
    bothOrNeither(t.overLimit, t.overLimitSince),
    index("licenses_vendor_mode_created").on(t.vendorId, t.mode, millisecondKey(t.createdAt), t.id),
    index("licenses_vendor_mode_customer").on(t.vendorId, t.mode, t.customerId),
    index("licenses_vendor_product_mode_status").on(t.vendorId, t.productId, t.mode, t.status),
    index("licenses_status_contract").on(t.status, t.contractEndsAt),
  ],
);

export const licenseOverrides = pgTable(
  "license_overrides",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    featuresAdd: text("features_add").array().notNull().default(sql`'{}'::text[]`),
    featuresRemove: text("features_remove").array().notNull().default(sql`'{}'::text[]`),
    limits: jsonb("limits").$type<Record<string, number>>().notNull().default({}),
    maxActivations: integer("max_activations"),
    documentSeconds: integer("document_seconds"),
    graceSeconds: integer("grace_seconds"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "license_overrides_pk", columns: [t.vendorId, t.productId, t.mode, t.licenseId] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ).onDelete("cascade"),
    check("license_overrides_max_activations", sql`${t.maxActivations} is null or ${t.maxActivations} >= 1`),
    check("license_overrides_document_seconds", sql`${t.documentSeconds} is null or ${t.documentSeconds} > 0`),
    check("license_overrides_grace_seconds", sql`${t.graceSeconds} is null or ${t.graceSeconds} >= 0`),
  ],
);

export const licenseKeys = pgTable(
  "license_keys",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    keyHash: sha256Hex("key_hash").notNull().unique("license_keys_key_hash_key"),
    keyPrefix: text("key_prefix").notNull(),
    status: text("status", { enum: LICENSE_KEY_STATUSES }).notNull().default("current"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    isOneOf(t.status, LICENSE_KEY_STATUSES),
    sha256HexCheck(t.keyHash),
    uniqueIndex("license_keys_one_current").on(t.licenseId).where(sql`${t.status} = 'current'`),
  ],
);

export const licenseDocuments = pgTable(
  "license_documents",
  {
    jti: text("jti").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    activationId: text("activation_id"),
    kid: text("kid").notNull(),
    termsHash: sha256Hex("terms_hash").notNull(),
    req: text("req"),
    srcHost: text("src_host"),
    iat: tstz("iat").notNull(),
    exp: tstz("exp").notNull(),
  },
  (t) => [
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId, t.activationId],
      [activations.vendorId, activations.productId, activations.mode, activations.licenseId, activations.id],
    ),
    sha256HexCheck(t.termsHash),
    check("license_documents_window", sql`${t.exp} > ${t.iat}`),
    index("license_documents_live_iat").on(t.vendorId, t.iat, t.licenseId).where(sql`${t.mode} = 'live'`),
    index("license_documents_license_id").on(t.licenseId, t.iat),
  ],
);

export const LICENSE_BULK_STATUSES = ["previewed", "pending", "running", "completed"] as const;
export type LicenseBulkStatus = (typeof LICENSE_BULK_STATUSES)[number];

export const LICENSE_BULK_ACTOR_TYPES = ["user", "api_key"] as const;

export type LicenseBulkFailure = { licenseId: string; code: string; message: string };

export const licenseBulkOperations = pgTable(
  "license_bulk_operations",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    status: text("status", { enum: LICENSE_BULK_STATUSES }).notNull(),
    actorType: text("actor_type", { enum: LICENSE_BULK_ACTOR_TYPES }).notNull(),
    actorId: text("actor_id").notNull(),
    selection: jsonb("selection").$type<Record<string, unknown>>().notNull(),
    action: jsonb("action").$type<Record<string, unknown>>().notNull(),
    selectionDigest: sha256Hex("selection_digest").notNull(),
    licenseIds: text("license_ids").array().notNull(),
    preview: jsonb("preview").$type<Record<string, unknown>>().notNull(),
    expiresAt: tstz("expires_at").notNull(),
    processed: integer("processed").notNull().default(0),
    changed: integer("changed").notNull().default(0),
    unchanged: integer("unchanged").notNull().default(0),
    failures: jsonb("failures").$type<LicenseBulkFailure[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    startedAt: tstz("started_at"),
    completedAt: tstz("completed_at"),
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
    isOneOf(t.status, LICENSE_BULK_STATUSES),
    isOneOf(t.actorType, LICENSE_BULK_ACTOR_TYPES),
    sha256HexCheck(t.selectionDigest),
    check("license_bulk_operations_counts", sql`${t.processed} >= 0 and ${t.changed} >= 0 and ${t.unchanged} >= 0`),
    index("license_bulk_operations_queue").on(t.status, t.createdAt),
    index("license_bulk_operations_vendor").on(t.vendorId, t.mode, t.createdAt),
  ],
);
