import { sql } from "drizzle-orm";
import { check, index, pgTable, text } from "drizzle-orm/pg-core";
import {
  bothOrNeither,
  createdAt,
  expiresAfterCreation,
  modeCheck,
  modeColumn,
  resellerProductIdsCheck,
  resellerRef,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    resellerProductId: text("reseller_product_id"),
    productIds: text("product_ids").array(),
    name: text("name").notNull(),
    keyHash: sha256Hex("key_hash").notNull().unique("api_keys_key_hash_key"),
    keyPrefix: text("key_prefix").notNull(),
    scopes: text("scopes").array().notNull(),
    expiresAt: tstz("expires_at"),
    lastUsedAt: tstz("last_used_at"),
    revokedAt: tstz("revoked_at"),
    createdBy: text("created_by"),
    resellerCreatorId: text("reseller_creator_id"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.resellerProductId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    sha256HexCheck(t.keyHash),
    bothOrNeither(t.resellerId, t.resellerProductId),
    resellerProductIdsCheck(t.resellerId, t.resellerProductId, t.productIds),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    check("api_keys_reseller_creator", sql`${t.resellerId} is null or ${t.createdBy} is null`),
    check("api_keys_reseller_creator_scope", sql`${t.resellerCreatorId} is null or ${t.resellerId} is not null`),
    index("api_keys_vendor_id_mode").on(t.vendorId, t.mode),
  ],
);
