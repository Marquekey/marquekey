import { newId } from "@marquekey/platform/ids";
import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { createdAt, matches, productRef, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const CATALOG_KEY_PATTERN = "^[a-z][a-zA-Z0-9_-]*(\\.[a-zA-Z0-9_-]+){0,3}$";

export const productFeatures = pgTable(
  "product_features",
  {
    id: text("id")
      .notNull()
      .unique("product_features_id_key")
      .$defaultFn(() => newId("feat_", new Date())),
    vendorId: vendorRef(),
    productId: productRef(),
    key: text("key").notNull(),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    sellable: boolean("sellable").notNull().default(true),
    archivedAt: tstz("archived_at"),
  },
  (t) => [
    primaryKey({ name: "product_features_pk", columns: [t.vendorId, t.productId, t.key] }),
    tenantKey(t, t.vendorId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    matches(t.key, CATALOG_KEY_PATTERN),
  ],
);

export const productLimits = pgTable(
  "product_limits",
  {
    id: text("id")
      .notNull()
      .unique("product_limits_id_key")
      .$defaultFn(() => newId("lim_", new Date())),
    vendorId: vendorRef(),
    productId: productRef(),
    key: text("key").notNull(),
    featureKey: text("feature_key"),
    unit: text("unit"),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    archivedAt: tstz("archived_at"),
  },
  (t) => [
    primaryKey({ name: "product_limits_pk", columns: [t.vendorId, t.productId, t.key] }),
    tenantKey(t, t.vendorId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk(
      [t.vendorId, t.productId, t.featureKey],
      [productFeatures.vendorId, productFeatures.productId, productFeatures.key],
    ),
    matches(t.key, CATALOG_KEY_PATTERN),
  ],
);

export const productMetadataSchemas = pgTable(
  "product_metadata_schemas",
  {
    id: text("id")
      .notNull()
      .unique("product_metadata_schemas_id_key")
      .$defaultFn(() => newId("msch_", new Date())),
    vendorId: vendorRef(),
    productId: productRef(),
    version: integer("version").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "product_metadata_schemas_pk", columns: [t.vendorId, t.productId, t.version] }),
    tenantKey(t, t.vendorId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    check("product_metadata_schemas_version_positive", sql`${t.version} >= 1`),
  ],
);
