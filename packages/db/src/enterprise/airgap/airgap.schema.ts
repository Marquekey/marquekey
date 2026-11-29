import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, text, unique } from "drizzle-orm/pg-core";
import {
  compositePublicKeyCheck,
  createdAt,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  publicKeyKid,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../../columns.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const AIRGAP_BATCH_DIRECTIONS = ["in", "out"] as const;
export type AirgapBatchDirection = (typeof AIRGAP_BATCH_DIRECTIONS)[number];

export const relays = pgTable(
  "relays",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    name: text("name").notNull(),
    licenseIds: text("license_ids").array().notNull().default(sql`'{}'::text[]`),
    publicKey: text("public_key").notNull(),
    kid: publicKeyKid("public_key", { prefixed: false }),
    lastImportAt: tstz("last_import_at"),
    lastExportAt: tstz("last_export_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("relays_kid").on(t.vendorId, t.productId, t.mode, t.kid),
    compositePublicKeyCheck(t.publicKey),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
  ],
);

export const airgapBatches = pgTable(
  "airgap_batches",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    direction: text("direction", { enum: AIRGAP_BATCH_DIRECTIONS }).notNull(),
    relayId: text("relay_id"),
    requestCount: integer("request_count").notNull(),
    okCount: integer("ok_count").notNull(),
    errorCount: integer("error_count").notNull(),
    inputSha256: sha256Hex("input_sha256").notNull(),
    result: jsonb("result").$type<unknown[]>().notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.relayId], [relays.vendorId, relays.productId, relays.mode, relays.id]),
    isOneOf(t.direction, AIRGAP_BATCH_DIRECTIONS),
    sha256HexCheck(t.inputSha256),
    check(
      "airgap_batches_counts",
      sql`${t.okCount} >= 0 and ${t.errorCount} >= 0 and ${t.okCount} + ${t.errorCount} = ${t.requestCount}`,
    ),
  ],
);
