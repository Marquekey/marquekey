import { sql } from "drizzle-orm";
import { boolean, check, pgTable, primaryKey, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { customers } from "../customers/customers.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const STRIPE_CONNECTION_KINDS = ["api_key", "connect"] as const;
export type StripeConnectionKind = (typeof STRIPE_CONNECTION_KINDS)[number];

export const STRIPE_CONNECTION_STATUSES = ["active", "revoked", "error", "disconnected"] as const;
export type StripeConnectionStatus = (typeof STRIPE_CONNECTION_STATUSES)[number];

export const STRIPE_EVENT_RESULTS = ["applied", "ignored", "mismatch", "routed"] as const;
export type StripeEventResult = (typeof STRIPE_EVENT_RESULTS)[number];

export const stripeConnections = pgTable(
  "stripe_connections",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    kind: text("kind", { enum: STRIPE_CONNECTION_KINDS }).notNull(),
    accountId: text("account_id").notNull(),
    secretEnc: encrypted("secret_enc"),
    webhookEndpointId: text("webhook_endpoint_id"),
    webhookSecretEnc: encrypted("webhook_secret_enc"),
    billingPortalConfigurationId: text("billing_portal_configuration_id"),
    livemode: boolean("livemode").notNull(),
    status: text("status", { enum: STRIPE_CONNECTION_STATUSES }).notNull().default("active"),
    lastError: text("last_error"),
    connectedAt: tstz("connected_at").notNull(),
    disconnectedAt: tstz("disconnected_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.mode, t.resellerId], [resellers.vendorId, resellers.mode, resellers.id]),
    isOneOf(t.kind, STRIPE_CONNECTION_KINDS),
    isOneOf(t.status, STRIPE_CONNECTION_STATUSES),
    encryptedCheck(t.secretEnc),
    encryptedCheck(t.webhookSecretEnc),
    check("stripe_connections_livemode", sql`${t.livemode} = (${t.mode} = 'live')`),
    check(
      "stripe_connections_disconnected_at",
      sql`(${t.status} = 'disconnected') = (${t.disconnectedAt} is not null)`,
    ),
    check(
      "stripe_connections_api_key_secrets",
      sql`(${t.kind} = 'api_key' and ${t.status} <> 'disconnected') = (${t.secretEnc} is not null and ${t.webhookSecretEnc} is not null)`,
    ),
    check("stripe_connections_connect_secrets", sql`${t.kind} = 'api_key' or ${t.secretEnc} is null`),
    uniqueIndex("stripe_connections_test_account")
      .on(t.vendorId, t.accountId)
      .where(sql`not ${t.livemode} and ${t.status} = 'active' and ${t.resellerId} is null`),
  ],
);

export const stripeCustomers = pgTable(
  "stripe_customers",
  {
    vendorId: vendorRef(),
    mode: modeColumn(),
    stripeConnectionId: text("stripe_connection_id").notNull(),
    customerId: text("customer_id").notNull(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "stripe_customers_pk", columns: [t.vendorId, t.mode, t.stripeConnectionId, t.customerId] }),
    unique("stripe_customers_connection_stripe_customer").on(t.stripeConnectionId, t.stripeCustomerId),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    tenantFk([t.vendorId, t.mode, t.customerId], [customers.vendorId, customers.mode, customers.id]),
  ],
);

export const stripeEvents = pgTable(
  "stripe_events",
  {
    vendorId: vendorRef(),
    mode: modeColumn(),
    stripeConnectionId: text("stripe_connection_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    result: text("result", { enum: STRIPE_EVENT_RESULTS }).notNull(),
  },
  (t) => [
    primaryKey({ name: "stripe_events_pk", columns: [t.stripeConnectionId, t.eventId] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    isOneOf(t.result, STRIPE_EVENT_RESULTS),
  ],
);
