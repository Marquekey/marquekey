import { type PgTableExtraConfigValue, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const resellerExchange = pgTable(
  "reseller_exchange",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    url: text("url").notNull(),
    tokenEnc: encrypted("token_enc").notNull(),
    remoteResellerId: text("remote_reseller_id"),
    lastSyncedAt: tstz("last_synced_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "reseller_exchange_pk", columns: [t.vendorId, t.productId, t.mode] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    encryptedCheck(t.tokenEnc),
  ],
);
