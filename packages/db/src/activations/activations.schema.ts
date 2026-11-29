import { ACTIVATION_STATUSES } from "@marquekey/contracts/enums";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  compositePublicKeyCheck,
  createdAt,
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
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { millisecondKey } from "../sort-key.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const INSTANCE_CHALLENGE_KINDS = ["nonce", "request"] as const;
export type InstanceChallengeKind = (typeof INSTANCE_CHALLENGE_KINDS)[number];

export const OFFLINE_REQUEST_KINDS = ["activation", "refresh", "deactivation"] as const;
export type OfflineRequestKind = (typeof OFFLINE_REQUEST_KINDS)[number];

export const activations = pgTable(
  "activations",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    instanceJkt: text("instance_jkt").notNull(),
    instancePublicKey: text("instance_public_key").notNull(),
    epoch: bigint("epoch", { mode: "number" }).notNull(),
    hostname: text("hostname"),
    labels: jsonb("labels").$type<Record<string, string>>(),
    version: text("version"),
    status: text("status", { enum: ACTIVATION_STATUSES }).notNull(),
    isOffline: boolean("is_offline").notNull().default(false),
    documentJti: text("document_jti"),
    documentKid: text("document_kid"),
    documentTermsHash: sha256Hex("document_terms_hash"),
    bundle: text("bundle"),
    documentExpiresAt: tstz("document_expires_at"),
    firstSeenAt: tstz("first_seen_at").notNull(),
    lastSeenAt: tstz("last_seen_at").notNull(),
    lastIpTruncated: text("last_ip_truncated"),
    lastSignatureAt: tstz("last_signature_at"),
    lastRequestAt: tstz("last_request_at"),
    takeovers: jsonb("takeovers").$type<string[]>().notNull().default([]),
    deactivatedAt: tstz("deactivated_at"),
    slotReleasedAt: tstz("slot_released_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("activations_license_tk").on(t.vendorId, t.productId, t.mode, t.licenseId, t.id),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    isOneOf(t.status, ACTIVATION_STATUSES),
    sha256HexCheck(t.documentTermsHash),
    compositePublicKeyCheck(t.instancePublicKey),
    check("activations_epoch", sql`${t.epoch} >= 0`),
    check("activations_deactivated_shape", sql`(${t.status} = 'deactivated') = (${t.deactivatedAt} is not null)`),
    check("activations_slot_released", sql`${t.slotReleasedAt} is null or ${t.status} = 'deactivated'`),
    uniqueIndex("activations_one_live_per_instance")
      .on(t.vendorId, t.productId, t.mode, t.licenseId, t.instanceJkt)
      .where(sql`${t.status} <> 'deactivated'`),
    index("activations_live_last_seen")
      .on(t.vendorId, t.lastSeenAt)
      .where(sql`${t.mode} = 'live' and ${t.status} = 'active'`),
    index("activations_vendor_mode_first_seen").on(t.vendorId, t.mode, millisecondKey(t.firstSeenAt), t.id),
    index("activations_license_instance").on(t.licenseId, t.instanceJkt, t.deactivatedAt.desc()),
  ],
);

export const instanceChallenges = pgTable(
  "instance_challenges",
  {
    instanceJkt: text("instance_jkt").notNull(),
    kind: text("kind", { enum: INSTANCE_CHALLENGE_KINDS }).notNull(),
    value: text("value").notNull(),
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [
    primaryKey({ name: "instance_challenges_pk", columns: [t.instanceJkt, t.kind, t.value] }),
    isOneOf(t.kind, INSTANCE_CHALLENGE_KINDS),
    index("instance_challenges_expires_at").on(t.expiresAt),
  ],
);

export const offlineRequests = pgTable(
  "offline_requests",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    kind: text("kind", { enum: OFFLINE_REQUEST_KINDS }).notNull(),
    requestHash: sha256Hex("request_hash").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.kind, OFFLINE_REQUEST_KINDS),
    sha256HexCheck(t.requestHash),
    uniqueIndex("offline_requests_request_hash").on(t.vendorId, t.productId, t.mode, t.requestHash),
  ],
);
