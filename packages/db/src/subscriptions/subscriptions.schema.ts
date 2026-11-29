import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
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
import { orders } from "../orders/orders.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { stripeConnections } from "../stripe/stripe.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const SUBSCRIPTION_KINDS = ["license", "support", "reseller"] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

export const SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export type MeterItems = Record<string, string>;

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id"),
    stripeConnectionId: text("stripe_connection_id").notNull(),
    stripeSubscriptionId: text("stripe_subscription_id").notNull(),
    kind: text("kind", { enum: SUBSCRIPTION_KINDS }).notNull(),
    resellerId: resellerRef(),
    status: text("status", { enum: SUBSCRIPTION_STATUSES }).notNull(),
    currentPeriodStart: tstz("current_period_start"),
    currentPeriodEnd: tstz("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    defaultPaymentMethod: text("default_payment_method"),
    lastPaymentError: text("last_payment_error"),
    lastPaymentFailedAt: tstz("last_payment_failed_at"),
    meterItems: jsonb("meter_items").$type<MeterItems>().notNull().default({}),
    syncedAt: tstz("synced_at"),
    syncRequestedAt: tstz("sync_requested_at"),
    syncRetryAt: tstz("sync_retry_at"),
    syncAttempts: integer("sync_attempts").notNull().default(0),
    syncFailingSince: tstz("sync_failing_since"),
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
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    isOneOf(t.kind, SUBSCRIPTION_KINDS),
    isOneOf(t.status, SUBSCRIPTION_STATUSES),
    check("subscriptions_license_by_kind", sql`(${t.kind} = 'reseller') = (${t.licenseId} is null)`),
    check("subscriptions_reseller_kind", sql`${t.kind} <> 'reseller' or ${t.resellerId} is not null`),
    check(
      "subscriptions_period",
      sql`${t.currentPeriodStart} is null or ${t.currentPeriodEnd} is null or ${t.currentPeriodEnd} > ${t.currentPeriodStart}`,
    ),
    check("subscriptions_sync_attempts", sql`${t.syncAttempts} >= 0`),
    uniqueIndex("subscriptions_stripe_subscription_id").on(t.stripeSubscriptionId),
    index("subscriptions_sync_requested")
      .on(t.syncRetryAt, t.syncRequestedAt)
      .where(sql`${t.syncRequestedAt} is not null`),
    uniqueIndex("subscriptions_live_per_license")
      .on(t.licenseId, t.kind)
      .where(sql`${t.status} in ('active', 'past_due', 'trialing')`),
  ],
);

export const STRIPE_CANCEL_REASONS = ["license_revoked", "duplicate", "order_mismatch"] as const;
export type StripeCancelReason = (typeof STRIPE_CANCEL_REASONS)[number];

export const stripeCancellations = pgTable(
  "stripe_cancellations",
  {
    stripeSubscriptionId: text("stripe_subscription_id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    stripeConnectionId: text("stripe_connection_id").notNull(),
    licenseId: text("license_id"),
    orderId: text("order_id"),
    reason: text("reason", { enum: STRIPE_CANCEL_REASONS }).notNull(),
    retryAt: tstz("retry_at"),
    attempts: integer("attempts").notNull().default(0),
    failingSince: tstz("failing_since"),
    createdAt: createdAt(),
  },
  (t) => [
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.orderId], [orders.vendorId, orders.productId, orders.mode, orders.id]),
    isOneOf(t.reason, STRIPE_CANCEL_REASONS),
    check("stripe_cancellations_attempts", sql`${t.attempts} >= 0`),
    index("stripe_cancellations_due").on(t.retryAt, t.createdAt),
  ],
);
