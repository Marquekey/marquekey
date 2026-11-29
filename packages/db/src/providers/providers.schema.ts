import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  encrypted,
  encryptedCheck,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { plans } from "../plans/plans.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { INTERVALS, type Interval } from "../store-settings/store-settings.schema.ts";
import { SLUG_PATTERN, vendors } from "../vendors/vendors.schema.ts";

export const PROVIDER_KINDS = ["paddle", "lemonsqueezy", "polar"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const PROVIDER_ENVIRONMENTS = ["sandbox", "production"] as const;
export type ProviderEnvironment = (typeof PROVIDER_ENVIRONMENTS)[number];

export const PROVIDER_STATUSES = ["active", "error", "revoked", "deleted"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export const PROVIDER_EVENT_RESULTS = [
  "applied",
  "ignored",
  "unmapped",
  "pending_purchase",
  "mismatch",
  "error",
] as const;
export type ProviderEventResult = (typeof PROVIDER_EVENT_RESULTS)[number];

export const PROVIDER_SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "paused", "canceled"] as const;
export type ProviderSubscriptionStatus = (typeof PROVIDER_SUBSCRIPTION_STATUSES)[number];

export type MappingAddons = { limit?: Record<string, number> };

export const paymentProviders = pgTable(
  "payment_providers",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: PROVIDER_KINDS }).notNull(),
    accountLabel: text("account_label").notNull(),
    apiKeyEnc: encrypted("api_key_enc"),
    webhookSecretEnc: encrypted("webhook_secret_enc"),
    webhookEndpointId: text("webhook_endpoint_id"),
    environment: text("environment", { enum: PROVIDER_ENVIRONMENTS }).notNull(),
    status: text("status", { enum: PROVIDER_STATUSES }).notNull().default("active"),
    lastError: text("last_error"),
    connectedAt: tstz("connected_at").notNull(),
    lastSweptAt: tstz("last_swept_at"),
    purgedBefore: tstz("purged_before"),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.kind, PROVIDER_KINDS),
    isOneOf(t.environment, PROVIDER_ENVIRONMENTS),
    isOneOf(t.status, PROVIDER_STATUSES),
    encryptedCheck(t.apiKeyEnc),
    encryptedCheck(t.webhookSecretEnc),
    check("payment_providers_environment", sql`(${t.environment} = 'sandbox') = (${t.mode} <> 'live')`),
    check("payment_providers_deleted_at", sql`(${t.status} = 'deleted') = (${t.deletedAt} is not null)`),
    check(
      "payment_providers_secrets",
      sql`(${t.status} <> 'deleted') = (${t.apiKeyEnc} is not null and ${t.webhookSecretEnc} is not null)`,
    ),
    index("payment_providers_vendor_mode").on(t.vendorId, t.mode, t.connectedAt),
  ],
);

export const providerMappings = pgTable(
  "provider_mappings",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    providerId: text("provider_id").notNull(),
    externalRef: text("external_ref").notNull(),
    planId: text("plan_id").notNull(),
    instances: integer("instances").notNull().default(1),
    addons: jsonb("addons").$type<MappingAddons>().notNull().default({}),
    supportLevelKey: text("support_level_key"),
    interval: text("interval", { enum: INTERVALS }).$type<Interval>(),
    perpetual: boolean("perpetual").notNull().default(false),
    checkoutUrl: text("checkout_url"),
    enabled: boolean("enabled").notNull().default(true),
    purgedBefore: tstz("purged_before"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.mode, t.providerId],
      [paymentProviders.vendorId, paymentProviders.mode, paymentProviders.id],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
    isOneOf(t.interval, INTERVALS),
    matches(t.supportLevelKey, SLUG_PATTERN),
    matches(t.checkoutUrl, "^https://"),
    check("provider_mappings_instances", sql`${t.instances} >= 1`),
    check("provider_mappings_perpetual_interval", sql`not ${t.perpetual} or ${t.interval} is null`),
    uniqueIndex("provider_mappings_external_ref").on(t.providerId, t.externalRef),
    index("provider_mappings_product").on(t.vendorId, t.productId, t.mode, t.providerId),
  ],
);

export const providerEvents = pgTable(
  "provider_events",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    providerId: text("provider_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    result: text("result", { enum: PROVIDER_EVENT_RESULTS }).notNull(),
    objectRef: text("object_ref"),
    purchaseRef: text("purchase_ref"),
    amount: bigint("amount", { mode: "number" }),
    currency: text("currency"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.mode, t.providerId],
      [paymentProviders.vendorId, paymentProviders.mode, paymentProviders.id],
    ),
    isOneOf(t.result, PROVIDER_EVENT_RESULTS),
    matches(t.currency, "^[a-z]{3}$"),
    check(
      "provider_events_amount",
      sql`(${t.amount} is null) = (${t.currency} is null) and (${t.amount} is null or ${t.amount} >= 0)`,
    ),
    uniqueIndex("provider_events_provider_event").on(t.providerId, t.eventId),
    index("provider_events_provider_received").on(t.providerId, t.receivedAt),
  ],
);

export const providerSubscriptions = pgTable(
  "provider_subscriptions",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    providerId: text("provider_id").notNull(),
    licenseId: text("license_id").notNull(),
    externalSubscriptionId: text("external_subscription_id").notNull(),
    externalCustomerId: text("external_customer_id").notNull(),
    status: text("status", { enum: PROVIDER_SUBSCRIPTION_STATUSES }).notNull(),
    currentPeriodEnd: tstz("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    syncedAt: tstz("synced_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.mode, t.providerId],
      [paymentProviders.vendorId, paymentProviders.mode, paymentProviders.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ).onDelete("cascade"),
    isOneOf(t.status, PROVIDER_SUBSCRIPTION_STATUSES),
    uniqueIndex("provider_subscriptions_external").on(t.providerId, t.externalSubscriptionId),
    uniqueIndex("provider_subscriptions_one_live_per_license")
      .on(t.vendorId, t.productId, t.mode, t.licenseId)
      .where(sql`${t.status} <> 'canceled'`),
    index("provider_subscriptions_provider").on(t.providerId, t.status),
  ],
);
