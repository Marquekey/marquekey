import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import { createdAt, matches, modeCheck, modeColumn, productRef, tenantFk, tstz, vendorRef } from "../../columns.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const ENVIRONMENT_SLUG_PATTERN = "^[a-z0-9-]{1,20}$";
export const ENVIRONMENT_COLOR_PATTERN = "^#[0-9a-f]{6}$";

export const environments = pgTable(
  "environments",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    slug: text("slug").notNull(),
    mode: modeColumn(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "environments_pk", columns: [t.vendorId, t.productId, t.slug] }),
    unique("environments_vendor_product_mode").on(t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    matches(t.slug, ENVIRONMENT_SLUG_PATTERN),
    matches(t.color, ENVIRONMENT_COLOR_PATTERN),
    check("environments_mode_of_slug", sql`${t.mode} = 'e_' || ${t.slug}`),
  ],
);
