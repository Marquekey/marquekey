import { pgTable, text, unique } from "drizzle-orm/pg-core";
import { matches, tenantFk, tenantKey, updatedAt, vendorRef } from "../columns.ts";
import { products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const TEXT_OVERRIDE_LOCALE_PATTERN = "^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$";
export const TEXT_OVERRIDE_KEY_PATTERN = "^[a-z][a-zA-Z0-9]*(\\.[a-z][a-zA-Z0-9]*)+$";

export const textOverrides = pgTable(
  "text_overrides",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    key: text("key").notNull(),
    locale: text("locale").notNull(),
    value: text("value").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    unique("text_overrides_scope_key_locale").on(t.vendorId, t.productId, t.key, t.locale).nullsNotDistinct(),
    matches(t.key, TEXT_OVERRIDE_KEY_PATTERN),
    matches(t.locale, TEXT_OVERRIDE_LOCALE_PATTERN),
  ],
);
