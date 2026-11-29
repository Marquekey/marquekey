import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { usageMeters } from "../meters/meters.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { stripeConnections } from "../stripe/stripe.schema.ts";
import { subscriptions } from "../subscriptions/subscriptions.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const USAGE_SOURCES = ["online", "offline"] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

export const usageReports = pgTable(
  "usage_reports",
  {
    id: text("id").notNull(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    activationId: text("activation_id").notNull(),
    reportedAt: tstz("reported_at").notNull(),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    source: text("source", { enum: USAGE_SOURCES }).notNull(),
    usage: jsonb("usage").$type<Record<string, number>>().notNull(),
    version: text("version"),
  },
  (t) => [
    primaryKey({ name: "usage_reports_pk", columns: [t.id, t.reportedAt] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.source, USAGE_SOURCES),
    index("usage_reports_activation_reported_at").on(t.activationId, t.reportedAt),
    index("usage_reports_vendor_received_at").on(t.vendorId, t.receivedAt),
  ],
);

export const usageDailyPeaks = pgTable(
  "usage_daily_peaks",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    activationId: text("activation_id").notNull(),
    key: text("key").notNull(),
    day: tstz("day").notNull(),
    peak: numeric("peak").notNull(),
  },
  (t) => [
    primaryKey({ name: "usage_daily_peaks_pk", columns: [t.vendorId, t.mode, t.activationId, t.key, t.day] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    index("usage_daily_peaks_vendor_mode_day").on(t.vendorId, t.mode, t.day),
  ],
);

export const USAGE_PERIOD_STATUSES = [
  "open",
  "closing",
  "billing",
  "invoiced",
  "exported",
  "skipped",
  "failed",
] as const;
export type UsagePeriodStatus = (typeof USAGE_PERIOD_STATUSES)[number];

export const USAGE_BILLING_PATHS = ["renewal_draft", "separate_invoice", "final"] as const;
export type UsageBillingPath = (typeof USAGE_BILLING_PATHS)[number];

export const USAGE_INVOICE_ITEM_KINDS = [
  "renewal_draft",
  "separate_invoice",
  "final",
  "prepaid_adjustment",
  "adjustment_credit",
] as const;
export type UsageInvoiceItemKind = (typeof USAGE_INVOICE_ITEM_KINDS)[number];

export type UsageAnomaly = { kind: string; at: string; detail?: Record<string, unknown> };

export const usagePeriods = pgTable(
  "usage_periods",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    meterId: text("meter_id").notNull(),
    subscriptionId: text("subscription_id"),
    startsAt: tstz("starts_at").notNull(),
    endsAt: tstz("ends_at").notNull(),
    status: text("status", { enum: USAGE_PERIOD_STATUSES }).notNull().default("open"),
    billingPath: text("billing_path", { enum: USAGE_BILLING_PATHS }),
    renewalInvoiceId: text("renewal_invoice_id"),
    unitAmount: integer("unit_amount"),
    months: numeric("months", { precision: 8, scale: 4, mode: "number" }).notNull().default(1),
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
    alertsSent: jsonb("alerts_sent").$type<string[]>().notNull().default([]),
    daily: jsonb("daily").$type<Record<string, number>>().notNull().default({}),
    observedMax: numeric("observed_max", { mode: "number" }).notNull().default(0),
    estimated: boolean("estimated").notNull().default(false),
    included: numeric("included", { mode: "number" }).notNull().default(0),
    prepaidQuantity: numeric("prepaid_quantity", { mode: "number" }).notNull().default(0),
    overageUnits: numeric("overage_units", { mode: "number" }).notNull().default(0),
    overrideValue: numeric("override_value", { mode: "number" }),
    overrideReason: text("override_reason"),
    overriddenBy: text("overridden_by"),
    disputedAt: tstz("disputed_at"),
    disputeMessage: text("dispute_message"),
    disputeResolvedAt: tstz("dispute_resolved_at"),
    disputeResolution: text("dispute_resolution"),
    anomalies: jsonb("anomalies").$type<UsageAnomaly[]>().notNull().default([]),
    closedAt: tstz("closed_at"),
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
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.meterId],
      [usageMeters.vendorId, usageMeters.productId, usageMeters.mode, usageMeters.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.subscriptionId],
      [subscriptions.vendorId, subscriptions.productId, subscriptions.mode, subscriptions.id],
    ),
    isOneOf(t.status, USAGE_PERIOD_STATUSES),
    isOneOf(t.billingPath, USAGE_BILLING_PATHS),
    check("usage_periods_range", sql`${t.endsAt} > ${t.startsAt}`),
    check("usage_periods_unit_amount", sql`${t.unitAmount} is null or ${t.unitAmount} >= 0`),
    check("usage_periods_months", sql`${t.months} > 0`),
    check("usage_periods_discount_percent", sql`${t.discountPercent} between 0 and 100`),
    check(
      "usage_periods_quantities",
      sql`${t.observedMax} >= 0 and ${t.included} >= 0 and ${t.prepaidQuantity} >= 0 and ${t.overageUnits} >= 0`,
    ),
    check("usage_periods_override_value", sql`${t.overrideValue} is null or ${t.overrideValue} >= 0`),
    unique("usage_periods_window").on(t.licenseId, t.meterId, t.startsAt),
    uniqueIndex("usage_periods_one_open").on(t.licenseId, t.meterId).where(sql`${t.status} = 'open'`),
    index("usage_periods_vendor_status_ends").on(t.vendorId, t.status, t.endsAt),
    index("usage_periods_subscription").on(t.subscriptionId),
  ],
);

export const usageInvoiceItems = pgTable(
  "usage_invoice_items",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    usagePeriodId: text("usage_period_id").notNull(),
    stripeConnectionId: text("stripe_connection_id").notNull(),
    stripeInvoiceId: text("stripe_invoice_id").notNull(),
    stripeInvoiceItemId: text("stripe_invoice_item_id"),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    units: numeric("units", { mode: "number" }).notNull(),
    kind: text("kind", { enum: USAGE_INVOICE_ITEM_KINDS }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.usagePeriodId],
      [usagePeriods.vendorId, usagePeriods.productId, usagePeriods.mode, usagePeriods.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    isOneOf(t.kind, USAGE_INVOICE_ITEM_KINDS),
    check("usage_invoice_items_units", sql`${t.units} >= 0`),
    unique("usage_invoice_items_idempotency_key").on(t.idempotencyKey),
    uniqueIndex("usage_invoice_items_one_charge")
      .on(t.usagePeriodId)
      .where(sql`${t.kind} in ('renewal_draft', 'separate_invoice', 'final')`),
    index("usage_invoice_items_period").on(t.usagePeriodId),
  ],
);

export const usageRollupCursors = pgTable(
  "usage_rollup_cursors",
  {
    vendorId: vendorRef(),
    receivedThrough: tstz("received_through").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ name: "usage_rollup_cursors_pk", columns: [t.vendorId] }), tenantFk([t.vendorId], [vendors.id])],
);
