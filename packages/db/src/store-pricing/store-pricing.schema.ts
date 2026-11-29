import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { CATALOG_KEY_PATTERN, productFeatures } from "../catalog/catalog.schema.ts";
import {
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { plans } from "../plans/plans.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { INTERVALS, type Interval } from "../store-settings/store-settings.schema.ts";
import { SLUG_PATTERN, vendors } from "../vendors/vendors.schema.ts";

export const PRICE_KINDS = ["plan", "feature"] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];

export const ADDON_KINDS = ["limit", "instances", "support"] as const;
export type AddonKind = (typeof ADDON_KINDS)[number];

export type Labels = Record<string, string>;

export const prices = pgTable(
  "prices",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: PRICE_KINDS }).notNull(),
    planId: text("plan_id"),
    featureKey: text("feature_key"),
    monthlyAmount: bigint("monthly_amount", { mode: "number" }).notNull(),
    onceAmount: bigint("once_amount", { mode: "number" }),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
    tenantFk(
      [t.vendorId, t.productId, t.featureKey],
      [productFeatures.vendorId, productFeatures.productId, productFeatures.key],
    ),
    isOneOf(t.kind, PRICE_KINDS),
    check("prices_plan_id", sql`(${t.kind} = 'plan') = (${t.planId} is not null)`),
    check("prices_feature_key", sql`(${t.kind} = 'feature') = (${t.featureKey} is not null)`),
    check("prices_amounts", sql`${t.monthlyAmount} >= 0 and (${t.onceAmount} is null or ${t.onceAmount} >= 0)`),
    uniqueIndex("prices_live_plan")
      .on(t.vendorId, t.productId, t.mode, t.planId)
      .where(sql`${t.kind} = 'plan' and ${t.archivedAt} is null`),
    uniqueIndex("prices_live_feature")
      .on(t.vendorId, t.productId, t.mode, t.featureKey)
      .where(sql`${t.kind} = 'feature' and ${t.archivedAt} is null`),
  ],
);

export const planStoreTerms = pgTable(
  "plan_store_terms",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    planId: text("plan_id").notNull(),
    allowsOffline: boolean("allows_offline").notNull().default(false),
    offlineMinInterval: text("offline_min_interval", { enum: INTERVALS }),
    includedSupportLevel: text("included_support_level"),
    perpetualIncludedInstances: integer("perpetual_included_instances"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "plan_store_terms_pk", columns: [t.vendorId, t.productId, t.mode, t.planId] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.planId],
      [plans.vendorId, plans.productId, plans.mode, plans.id],
    ).onDelete("cascade"),
    isOneOf(t.offlineMinInterval, INTERVALS),
    matches(t.includedSupportLevel, SLUG_PATTERN),
    check(
      "plan_store_terms_perpetual_included_instances",
      sql`${t.perpetualIncludedInstances} is null or ${t.perpetualIncludedInstances} >= 1`,
    ),
  ],
);

export const storePlans = pgTable(
  "store_plans",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    planId: text("plan_id").notNull(),
    nameLabels: jsonb("name_labels").$type<Labels>().notNull(),
    descriptionLabels: jsonb("description_labels").$type<Labels>().notNull().default({}),
    features: text("features").array(),
    defaultInterval: text("default_interval", { enum: INTERVALS }).$type<Interval>(),
    defaultInstances: integer("default_instances").notNull().default(1),
    isPublished: boolean("is_published").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    contactSalesOnly: boolean("contact_sales_only").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
    isOneOf(t.defaultInterval, INTERVALS),
    check("store_plans_default_instances", sql`${t.defaultInstances} >= 1`),
  ],
);

export const addons = pgTable(
  "addons",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: ADDON_KINDS }).notNull(),
    limitKey: text("limit_key"),
    unitMonthly: bigint("unit_monthly", { mode: "number" }),
    unitOnce: bigint("unit_once", { mode: "number" }),
    maxUnits: integer("max_units").notNull(),
    requiresFeature: text("requires_feature"),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.kind, ADDON_KINDS),
    check("addons_limit_key", sql`(${t.kind} = 'limit') = (${t.limitKey} is not null)`),
    matches(t.limitKey, CATALOG_KEY_PATTERN),
    matches(t.requiresFeature, CATALOG_KEY_PATTERN),
    check("addons_max_units", sql`${t.maxUnits} >= 1`),
    check(
      "addons_amounts",
      sql`(${t.unitMonthly} is null or ${t.unitMonthly} >= 0) and (${t.unitOnce} is null or ${t.unitOnce} >= 0)`,
    ),
  ],
);

export const supportLevels = pgTable(
  "support_levels",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    key: text("key").notNull(),
    rank: integer("rank").notNull(),
    labels: jsonb("labels").$type<Labels>().notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull().default({}),
    monthlyAmount: bigint("monthly_amount", { mode: "number" }),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    matches(t.key, SLUG_PATTERN),
    check("support_levels_rank", sql`${t.rank} >= 0`),
    check("support_levels_monthly_amount", sql`${t.monthlyAmount} is null or ${t.monthlyAmount} >= 0`),
    uniqueIndex("support_levels_live_key")
      .on(t.vendorId, t.productId, t.mode, t.key)
      .where(sql`${t.archivedAt} is null`),
  ],
);
