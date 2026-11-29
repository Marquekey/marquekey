import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  compositePublicKeyCheck,
  createdAt,
  expiresAfterCreation,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { customers } from "../customers/customers.schema.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { storeCustomers } from "../store-users/store-users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const TRIAL_SOURCES = ["instance", "store", "sales"] as const;
export type TrialSource = (typeof TRIAL_SOURCES)[number];

export const TRIAL_ABUSE_SIGNAL_KINDS = ["ip"] as const;
export type TrialAbuseSignalKind = (typeof TRIAL_ABUSE_SIGNAL_KINDS)[number];

export const trials = pgTable(
  "trials",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    customerId: text("customer_id").notNull(),
    storeCustomerId: text("store_customer_id"),
    source: text("source", { enum: TRIAL_SOURCES }).notNull(),
    instanceJkt: text("instance_jkt"),
    instancePublicKey: text("instance_public_key"),
    nonceHash: sha256Hex("nonce_hash"),
    requestIdHash: sha256Hex("request_id_hash"),
    endsAt: tstz("ends_at").notNull(),
    selfExtendedAt: tstz("self_extended_at"),
    endingNoticedAt: tstz("ending_noticed_at"),
    salesExtendedSeconds: integer("sales_extended_seconds").notNull().default(0),
    convertedAt: tstz("converted_at"),
    endedAt: tstz("ended_at"),
    createdAt: createdAt(),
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
    tenantFk([t.vendorId, t.mode, t.customerId], [customers.vendorId, customers.mode, customers.id]),
    tenantFk(
      [t.vendorId, t.mode, t.storeCustomerId],
      [storeCustomers.vendorId, storeCustomers.mode, storeCustomers.id],
    ),
    isOneOf(t.source, TRIAL_SOURCES),
    sha256HexCheck(t.nonceHash),
    sha256HexCheck(t.requestIdHash),
    compositePublicKeyCheck(t.instancePublicKey),
    check("trials_instance_source", sql`${t.source} <> 'store' or ${t.instanceJkt} is null`),
    check("trials_store_customer_source", sql`(${t.source} = 'sales') = (${t.storeCustomerId} is null)`),
    check(
      "trials_request_source",
      sql`(${t.source} = 'instance') = (${t.instancePublicKey} is not null and ${t.nonceHash} is not null)`,
    ),
    check("trials_instance_key", sql`${t.instancePublicKey} is null or ${t.instanceJkt} is not null`),
    check("trials_request_id_source", sql`${t.requestIdHash} is null or ${t.source} = 'instance'`),
    check("trials_sales_extended_seconds", sql`${t.salesExtendedSeconds} >= 0`),
    unique("trials_license").on(t.vendorId, t.productId, t.mode, t.licenseId),
    unique("trials_customer").on(t.vendorId, t.productId, t.mode, t.customerId),
    unique("trials_store_customer").on(t.vendorId, t.productId, t.mode, t.storeCustomerId),
    uniqueIndex("trials_instance_jkt")
      .on(t.vendorId, t.productId, t.mode, t.instanceJkt)
      .where(sql`${t.instanceJkt} is not null`),
    uniqueIndex("trials_nonce_hash").on(t.nonceHash).where(sql`${t.nonceHash} is not null`),
    uniqueIndex("trials_request_id_hash").on(t.requestIdHash).where(sql`${t.requestIdHash} is not null`),
  ],
);

export const trialClaims = pgTable(
  "trial_claims",
  {
    nonceHash: sha256Hex("nonce_hash").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    trialId: text("trial_id").notNull(),
    claimedAt: tstz("claimed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.trialId],
      [trials.vendorId, trials.productId, trials.mode, trials.id],
    ).onDelete("cascade"),
    sha256HexCheck(t.nonceHash),
  ],
);

export const trialAbuseSignals = pgTable(
  "trial_abuse_signals",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: TRIAL_ABUSE_SIGNAL_KINDS }).notNull(),
    valueHash: sha256Hex("value_hash").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({
      name: "trial_abuse_signals_pk",
      columns: [t.vendorId, t.productId, t.mode, t.kind, t.valueHash, t.day],
    }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.kind, TRIAL_ABUSE_SIGNAL_KINDS),
    sha256HexCheck(t.valueHash),
    check("trial_abuse_signals_count", sql`${t.count} >= 0`),
  ],
);

export const trialRequests = pgTable(
  "trial_requests",
  {
    idHash: sha256Hex("id_hash").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    request: text("request").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    sha256HexCheck(t.idHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    index("trial_requests_expires_at").on(t.expiresAt),
  ],
);
