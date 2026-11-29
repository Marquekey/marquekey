import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  matches,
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
import { customers } from "../customers/customers.schema.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { paymentProviders } from "../providers/providers.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { storePlans } from "../store-pricing/store-pricing.schema.ts";
import { CURRENCY_PATTERN } from "../store-settings/store-settings.schema.ts";
import { storeCustomers } from "../store-users/store-users.schema.ts";
import { stripeConnections } from "../stripe/stripe.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ORDER_KINDS = [
  "subscription",
  "change",
  "perpetual",
  "perpetual_extension",
  "support",
  "payment_link",
  "reseller",
] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];

export const ORDER_STATUSES = ["pending", "paid", "expired", "failed", "mismatch", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: ORDER_KINDS }).notNull(),
    storeCustomerId: text("store_customer_id"),
    customerId: text("customer_id").notNull(),
    licenseId: text("license_id"),
    resellerId: resellerRef(),
    soldResellerId: text("sold_reseller_id"),
    providerId: text("provider_id"),
    externalPurchaseRef: text("external_purchase_ref"),
    storePlanId: text("store_plan_id"),
    terms: jsonb("terms").$type<Record<string, unknown>>().notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    status: text("status", { enum: ORDER_STATUSES }).notNull().default("pending"),
    mismatchReason: text("mismatch_reason"),
    stripeConnectionId: text("stripe_connection_id"),
    stripeCheckoutSessionId: text("stripe_checkout_session_id"),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    effectiveAt: tstz("effective_at"),
    paidAt: tstz("paid_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.mode, t.customerId], [customers.vendorId, customers.mode, customers.id]),
    tenantFk(
      [t.vendorId, t.mode, t.storeCustomerId],
      [storeCustomers.vendorId, storeCustomers.mode, storeCustomers.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.soldResellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
      "orders_sold_reseller_fk",
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.storePlanId],
      [storePlans.vendorId, storePlans.productId, storePlans.mode, storePlans.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.providerId],
      [paymentProviders.vendorId, paymentProviders.mode, paymentProviders.id],
    ),
    isOneOf(t.kind, ORDER_KINDS),
    isOneOf(t.status, ORDER_STATUSES),
    matches(t.currency, CURRENCY_PATTERN),
    check("orders_amount", sql`${t.amount} >= 0`),
    check("orders_payment_source", sql`(${t.providerId} is null) = (${t.stripeConnectionId} is not null)`),
    check(
      "orders_external_purchase_ref_provider",
      sql`${t.externalPurchaseRef} is null or ${t.providerId} is not null`,
    ),
    check("orders_mismatch_reason", sql`(${t.status} = 'mismatch') = (${t.mismatchReason} is not null)`),
    unique("orders_stripe_checkout_session_id_key").on(t.stripeCheckoutSessionId),
    uniqueIndex("orders_stripe_payment_intent_id")
      .on(t.stripePaymentIntentId)
      .where(sql`${t.stripePaymentIntentId} is not null`),
    uniqueIndex("orders_external_purchase")
      .on(t.providerId, t.externalPurchaseRef)
      .where(sql`${t.providerId} is not null`),
    uniqueIndex("orders_one_pending_per_license")
      .on(t.vendorId, t.productId, t.mode, t.licenseId)
      .where(sql`${t.status} = 'pending' and ${t.licenseId} is not null`),
    index("orders_vendor_mode_customer").on(t.vendorId, t.mode, t.customerId, t.createdAt),
    index("orders_status_created").on(t.status, t.createdAt),
  ],
);
