import { index, pgTable, text } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const SALES_CONTACT_STATUSES = ["new", "handled"] as const;
export type SalesContactStatus = (typeof SALES_CONTACT_STATUSES)[number];

export const salesContacts = pgTable(
  "sales_contacts",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    company: text("company"),
    message: text("message"),
    planHint: text("plan_hint"),
    instanceJkt: text("instance_jkt"),
    ipTruncated: text("ip_truncated"),
    status: text("status", { enum: SALES_CONTACT_STATUSES }).notNull().default("new"),
    createdAt: createdAt(),
    anonymizedAt: tstz("anonymized_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    isOneOf(t.status, SALES_CONTACT_STATUSES),
    index("sales_contacts_vendor_status").on(t.vendorId, t.mode, t.status, t.createdAt),
  ],
);
