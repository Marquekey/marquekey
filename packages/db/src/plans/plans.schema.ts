import { PLAN_KINDS } from "@marquekey/contracts/enums";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  unique,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  resellerScope,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { SLUG_PATTERN, vendors } from "../vendors/vendors.schema.ts";

export const LICENSING_MODELS = ["node_locked", "floating"] as const;
export type LicensingModel = (typeof LICENSING_MODELS)[number];

export const LICENSE_TERMS = ["fixed", "subscription", "perpetual", "trial"] as const;
export type LicenseTerm = (typeof LICENSE_TERMS)[number];

export const ENTITLEMENT_KINDS = ["feature", "limit", "wildcard"] as const;
export type EntitlementKind = (typeof ENTITLEMENT_KINDS)[number];

export const WILDCARD_KEY = "*";

export const plans = pgTable(
  "plans",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    resellerScope: resellerScope(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    kind: text("kind", { enum: PLAN_KINDS }).notNull().default("license"),
    isSystem: boolean("is_system").notNull().default(false),
    sellable: boolean("sellable").notNull().default(true),
    licensingModel: text("licensing_model", { enum: LICENSING_MODELS }).notNull().default("node_locked"),
    maxActivations: integer("max_activations").notNull(),
    documentSeconds: integer("document_seconds").notNull(),
    offlineDocumentSeconds: integer("offline_document_seconds"),
    graceSeconds: integer("grace_seconds").notNull(),
    holdsPlaceUntilExpiry: boolean("holds_place_until_expiry").notNull().default(true),
    termDefault: text("term_default", { enum: LICENSE_TERMS }).notNull().default("fixed"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    msv: integer("msv"),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("plans_vendor_product_mode_scope_tk").on(t.vendorId, t.productId, t.mode, t.resellerScope, t.id),
    unique("plans_vendor_product_mode_scope_slug").on(t.vendorId, t.productId, t.mode, t.resellerScope, t.slug),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.kind, PLAN_KINDS),
    isOneOf(t.licensingModel, LICENSING_MODELS),
    isOneOf(t.termDefault, LICENSE_TERMS),
    matches(t.slug, SLUG_PATTERN),
    check("plans_max_activations", sql`${t.maxActivations} >= 1`),
    check("plans_document_seconds", sql`${t.documentSeconds} > 0`),
    check(
      "plans_offline_document_seconds",
      sql`${t.offlineDocumentSeconds} is null or ${t.offlineDocumentSeconds} > 0`,
    ),
    check("plans_grace_seconds", sql`${t.graceSeconds} >= 0`),
    check("plans_msv", sql`${t.msv} is null or ${t.msv} >= 1`),
    index("plans_floating").on(t.vendorId).where(sql`${t.licensingModel} = 'floating'`),
  ],
);

export const planEntitlements = pgTable(
  "plan_entitlements",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    planId: text("plan_id").notNull(),
    kind: text("kind", { enum: ENTITLEMENT_KINDS }).notNull(),
    key: text("key").notNull(),
    value: bigint("value", { mode: "number" }),
  },
  (t) => [
    primaryKey({ name: "plan_entitlements_pk", columns: [t.vendorId, t.productId, t.mode, t.planId, t.kind, t.key] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.planId],
      [plans.vendorId, plans.productId, plans.mode, plans.id],
    ).onDelete("cascade"),
    isOneOf(t.kind, ENTITLEMENT_KINDS),
    check("plan_entitlements_limit_value", sql`(${t.kind} = 'limit') = (${t.value} is not null)`),
    check(
      "plan_entitlements_wildcard_key",
      sql`(${t.kind} = 'wildcard') = (${t.key} = ${sql.raw(`'${WILDCARD_KEY}'`)})`,
    ),
  ],
);
