import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { CLOUD_PRICE_INTERVALS, cloudPlans } from "../cloud-plans/cloud-plans.schema.ts";
import { createdAt, encrypted, encryptedCheck, isOneOf, tenantFk, tstz, updatedAt, vendorRef } from "../columns.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const VENDOR_SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "canceled",
  "paused",
] as const;
export type VendorSubscriptionStatus = (typeof VENDOR_SUBSCRIPTION_STATUSES)[number];
export const EXISTING_SUBSCRIPTION_STATUSES: readonly VendorSubscriptionStatus[] = [
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "paused",
];

export const vendorSubscriptions = pgTable(
  "vendor_subscriptions",
  {
    vendorId: vendorRef().primaryKey(),
    stripeCustomerId: text("stripe_customer_id").notNull().unique("vendor_subscriptions_stripe_customer_id_key"),
    stripeSubscriptionId: text("stripe_subscription_id").unique("vendor_subscriptions_stripe_subscription_id_key"),
    status: text("status", { enum: VENDOR_SUBSCRIPTION_STATUSES }).notNull(),
    planId: text("plan_id").references(() => cloudPlans.id),
    priceAmount: integer("price_amount"),
    priceInterval: text("price_interval", { enum: CLOUD_PRICE_INTERVALS }),
    currentPeriodStart: tstz("current_period_start"),
    currentPeriodEnd: tstz("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    pastDueSince: tstz("past_due_since"),
    lastPaymentError: text("last_payment_error"),
    stripeReadAt: tstz("stripe_read_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.status, VENDOR_SUBSCRIPTION_STATUSES),
    isOneOf(t.priceInterval, CLOUD_PRICE_INTERVALS),
    index("vendor_subscriptions_plan_id").on(t.planId),
  ],
);

export const platformStripeEvents = pgTable(
  "platform_stripe_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    receivedAt: tstz("received_at").notNull().defaultNow(),
  },
  (t) => [index("platform_stripe_events_received_at").on(t.receivedAt)],
);

export const platformBillingSettings = pgTable(
  "platform_billing_settings",
  {
    id: integer("id").primaryKey().default(1),
    stripeSecretKeyEnc: encrypted("stripe_secret_key_enc"),
    stripeKeyFingerprint: text("stripe_key_fingerprint"),
    stripeKeyLast4: text("stripe_key_last4"),
    livemode: boolean("livemode"),
    stripeAccountId: text("stripe_account_id"),
    webhookEndpointId: text("webhook_endpoint_id"),
    webhookSecretEnc: encrypted("webhook_secret_enc"),
    manualWebhookSecretEnc: encrypted("manual_webhook_secret_enc"),
    portalConfigurationId: text("portal_configuration_id"),
    currency: text("currency").notNull().default("usd"),
    webhookLastErrorAt: tstz("webhook_last_error_at"),
    webhookLastError: text("webhook_last_error"),
    updatedAt: updatedAt(),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("platform_billing_settings_single_row", sql`${t.id} = 1`),
    encryptedCheck(t.stripeSecretKeyEnc),
    encryptedCheck(t.webhookSecretEnc),
    encryptedCheck(t.manualWebhookSecretEnc),
  ],
);
