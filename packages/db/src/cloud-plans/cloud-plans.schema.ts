import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, matches, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const CLOUD_PLAN_KINDS = ["standard", "custom", "internal"] as const;
export type CloudPlanKind = (typeof CLOUD_PLAN_KINDS)[number];

export const CLOUD_SUPPORT_LEVELS = ["community", "email_72h", "email_24h", "contract"] as const;
export type CloudSupportLevel = (typeof CLOUD_SUPPORT_LEVELS)[number];

export const CLOUD_SLAS = ["none", "99_9", "contract"] as const;
export type CloudSla = (typeof CLOUD_SLAS)[number];

export const CLOUD_PLAN_APPLIES = ["immediate", "next_period"] as const;
export type CloudPlanApplies = (typeof CLOUD_PLAN_APPLIES)[number];

export const CLOUD_PRICE_INTERVALS = ["month", "year"] as const;
export type CloudPriceInterval = (typeof CLOUD_PRICE_INTERVALS)[number];

export const VENDOR_PLAN_ASSIGNERS = ["signup", "stripe", "operator", "system"] as const;
export type VendorPlanAssigner = (typeof VENDOR_PLAN_ASSIGNERS)[number];

export const VENDOR_PLAN_CHANGE_REASONS = [
  "checkout",
  "upgrade",
  "downgrade",
  "dunning",
  "operator",
  "plan_edited",
] as const;
export type VendorPlanChangeReason = (typeof VENDOR_PLAN_CHANGE_REASONS)[number];

export const CLOUD_PLAN_KEY_PATTERN = "^[a-z0-9]([a-z0-9_-]{0,38}[a-z0-9])?$";

export const cloudPlans = pgTable(
  "cloud_plans",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull().unique("cloud_plans_key_key"),
    kind: text("kind", { enum: CLOUD_PLAN_KINDS }).notNull(),
    name: text("name").notNull(),
    public: boolean("public").notNull().default(false),
    selfService: boolean("self_service").notNull().default(false),
    supportLevel: text("support_level", { enum: CLOUD_SUPPORT_LEVELS }).notNull(),
    sla: text("sla", { enum: CLOUD_SLAS }).notNull(),
    position: integer("position").notNull().default(0),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [
    isOneOf(t.kind, CLOUD_PLAN_KINDS),
    isOneOf(t.supportLevel, CLOUD_SUPPORT_LEVELS),
    isOneOf(t.sla, CLOUD_SLAS),
    matches(t.key, CLOUD_PLAN_KEY_PATTERN),
    check("cloud_plans_public_standard", sql`not ${t.public} or ${t.kind} = 'standard'`),
  ],
);

export const cloudPlanVersions = pgTable(
  "cloud_plan_versions",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => cloudPlans.id),
    maxActiveLicenses: integer("max_active_licenses").notNull(),
    maxProducts: integer("max_products").notNull(),
    maxUsers: integer("max_users").notNull(),
    maxDomains: integer("max_domains").notNull(),
    capabilities: text("capabilities").array().notNull().default(sql`'{}'::text[]`),
    limits: jsonb("limits").$type<Record<string, number>>().notNull().default({}),
    quotas: jsonb("quotas").$type<Record<string, number>>().notNull().default({}),
    poweredBy: boolean("powered_by").notNull().default(true),
    customDomains: boolean("custom_domains").notNull().default(false),
    applies: text("applies", { enum: CLOUD_PLAN_APPLIES }).notNull(),
    effectiveFrom: tstz("effective_from").notNull(),
    announcedAt: tstz("announced_at"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("cloud_plan_versions_plan_effective_from").on(t.planId, t.effectiveFrom),
    index("cloud_plan_versions_plan_id").on(t.planId, t.effectiveFrom),
    isOneOf(t.applies, CLOUD_PLAN_APPLIES),
    check(
      "cloud_plan_versions_limits_not_negative",
      sql`${t.maxActiveLicenses} >= 0 and ${t.maxProducts} >= 0 and ${t.maxUsers} >= 0 and ${t.maxDomains} >= 0`,
    ),
    check("cloud_plan_versions_limits_object", sql`jsonb_typeof(${t.limits}) = 'object'`),
    check("cloud_plan_versions_quotas_object", sql`jsonb_typeof(${t.quotas}) = 'object'`),
  ],
);

export const cloudPlanPrices = pgTable(
  "cloud_plan_prices",
  {
    planId: text("plan_id")
      .notNull()
      .references(() => cloudPlans.id),
    interval: text("interval", { enum: CLOUD_PRICE_INTERVALS }).notNull(),
    currency: text("currency").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    stripeProductId: text("stripe_product_id"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "cloud_plan_prices_pk", columns: [t.planId, t.interval, t.currency] }),
    isOneOf(t.interval, CLOUD_PRICE_INTERVALS),
    matches(t.currency, "^[a-z]{3}$"),
    check("cloud_plan_prices_amount_not_negative", sql`${t.amount} >= 0`),
  ],
);

export const vendorPlans = pgTable(
  "vendor_plans",
  {
    vendorId: vendorRef().primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => cloudPlans.id),
    assignedBy: text("assigned_by", { enum: VENDOR_PLAN_ASSIGNERS }).notNull(),
    since: tstz("since").notNull().defaultNow(),
    overLimitSince: tstz("over_limit_since"),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.assignedBy, VENDOR_PLAN_ASSIGNERS),
    index("vendor_plans_plan_id").on(t.planId),
  ],
);

export const vendorPlanChanges = pgTable(
  "vendor_plan_changes",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    fromPlanId: text("from_plan_id").references(() => cloudPlans.id),
    toPlanId: text("to_plan_id")
      .notNull()
      .references(() => cloudPlans.id),
    reason: text("reason", { enum: VENDOR_PLAN_CHANGE_REASONS }).notNull(),
    actor: text("actor").notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.reason, VENDOR_PLAN_CHANGE_REASONS),
    index("vendor_plan_changes_vendor_at").on(t.vendorId, t.at),
  ],
);
