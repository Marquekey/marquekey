import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { apiKeys } from "../api-keys/api-keys.schema.ts";
import {
  bothOrNeither,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  resellerProductIdsCheck,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const LISTEN_CREDENTIAL_KINDS = ["cookie", "cli", "api_key"] as const;
export type ListenCredentialKind = (typeof LISTEN_CREDENTIAL_KINDS)[number];

export const devListenSessions = pgTable(
  "dev_listen_sessions",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    resellerProductId: text("reseller_product_id"),
    sessionId: text("session_id"),
    apiKeyId: text("api_key_id"),
    events: text("events").array().notNull(),
    productIds: text("product_ids").array(),
    connectedAt: tstz("connected_at").notNull(),
    lastSeenAt: tstz("last_seen_at").notNull(),
    endedAt: tstz("ended_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode, { liveAllowed: false }),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.resellerProductId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    tenantFk([t.vendorId, t.mode, t.apiKeyId], [apiKeys.vendorId, apiKeys.mode, apiKeys.id]).onDelete("cascade"),
    check("dev_listen_sessions_one_credential", sql`(${t.sessionId} is null) <> (${t.apiKeyId} is null)`),
    bothOrNeither(t.resellerId, t.resellerProductId),
    resellerProductIdsCheck(t.resellerId, t.resellerProductId, t.productIds),
    index("dev_listen_sessions_open").on(t.vendorId, t.mode).where(sql`${t.endedAt} is null`),
  ],
);

export const devListenSecrets = pgTable(
  "dev_listen_secrets",
  {
    vendorId: vendorRef(),
    mode: modeColumn(),
    credentialKind: text("credential_kind", { enum: LISTEN_CREDENTIAL_KINDS }).notNull(),
    credentialId: text("credential_id").notNull(),
    secretEnc: encrypted("secret_enc").notNull(),
    rotatedAt: tstz("rotated_at"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: "dev_listen_secrets_pk",
      columns: [t.vendorId, t.mode, t.credentialKind, t.credentialId],
    }),
    modeCheck(t.mode, { liveAllowed: false }),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.credentialKind, LISTEN_CREDENTIAL_KINDS),
    encryptedCheck(t.secretEnc),
  ],
);
