import { pgTable, text, unique } from "drizzle-orm/pg-core";
import { brands } from "../../brands/brands.schema.ts";
import { createdAt, productRef, tenantFk, vendorRef } from "../../columns.ts";
import { products } from "../../products/products.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const brandAssignments = pgTable(
  "brand_assignments",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    locale: text("locale"),
    brandId: text("brand_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("brand_assignments_product_locale").on(t.vendorId, t.productId, t.locale).nullsNotDistinct(),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.brandId], [brands.vendorId, brands.id]).onDelete("cascade"),
  ],
);
