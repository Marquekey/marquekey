import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const METER_BILLING_MODES = ["true_up"] as const;
export type MeterBillingMode = (typeof METER_BILLING_MODES)[number];

export const METER_STATUSES = ["active", "archiving", "archived"] as const;
export type MeterStatus = (typeof METER_STATUSES)[number];

export const ALERT_TARGETS = ["meter", "limit"] as const;
export type AlertTarget = (typeof ALERT_TARGETS)[number];

export const ALERT_NOTIFY = ["vendor", "customer", "both"] as const;
export type AlertNotify = (typeof ALERT_NOTIFY)[number];

export const usageMeters = pgTable(
  "usage_meters",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    key: text("key").notNull(),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    unitLabels: jsonb("unit_labels").$type<Record<string, string>>().notNull().default({}),
    billingMode: text("billing_mode", { enum: METER_BILLING_MODES }).notNull().default("true_up"),
    includedDefault: integer("included_default"),
    unitAmount: integer("unit_amount"),
    minQuantity: integer("min_quantity").notNull().default(0),
    maxQuantity: integer("max_quantity"),
    adjustNextPeriod: boolean("adjust_next_period").notNull().default(true),
    billFinalPeriod: boolean("bill_final_period").notNull().default(true),
    holdOnDispute: boolean("hold_on_dispute").notNull().default(false),
    floorFromLimit: boolean("floor_from_limit").notNull().default(false),
    stripeProductIds: jsonb("stripe_product_ids").$type<Record<string, string>>().notNull().default({}),
    status: text("status", { enum: METER_STATUSES }).notNull().default("active"),
    createdAt: createdAt(),
    archivedAt: tstz("archived_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.billingMode, METER_BILLING_MODES),
    isOneOf(t.status, METER_STATUSES),
    check("usage_meters_included_default", sql`${t.includedDefault} is null or ${t.includedDefault} >= 0`),
    check("usage_meters_unit_amount", sql`${t.unitAmount} is null or ${t.unitAmount} >= 0`),
    check("usage_meters_min_quantity", sql`${t.minQuantity} >= 0`),
    check("usage_meters_max_quantity", sql`${t.maxQuantity} is null or ${t.maxQuantity} >= ${t.minQuantity}`),
    uniqueIndex("usage_meters_live_key")
      .on(t.vendorId, t.productId, t.mode, t.key)
      .where(sql`${t.status} in ('active', 'archiving')`),
  ],
);

export const usageAlertRules = pgTable(
  "usage_alert_rules",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    target: text("target", { enum: ALERT_TARGETS }).notNull(),
    key: text("key").notNull(),
    thresholdPercent: integer("threshold_percent").notNull(),
    notify: text("notify", { enum: ALERT_NOTIFY }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.target, ALERT_TARGETS),
    isOneOf(t.notify, ALERT_NOTIFY),
    check("usage_alert_rules_threshold", sql`${t.thresholdPercent} between 1 and 200`),
  ],
);
