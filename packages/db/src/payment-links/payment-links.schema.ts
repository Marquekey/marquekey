import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import {
  createdAt,
  expiresAfterCreation,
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
import { contacts, customers } from "../customers/customers.schema.ts";
import { orders } from "../orders/orders.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const PAYMENT_LINK_STATUSES = ["open", "paid", "expired", "canceled"] as const;
export type PaymentLinkStatus = (typeof PAYMENT_LINK_STATUSES)[number];

export const paymentLinks = pgTable(
  "payment_links",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    tokenHash: sha256Hex("token_hash").notNull().unique("payment_links_token_hash_key"),
    customerId: text("customer_id").notNull(),
    contactId: text("contact_id").notNull(),
    quote: jsonb("quote").$type<Record<string, unknown>>().notNull(),
    expiresAt: tstz("expires_at").notNull(),
    status: text("status", { enum: PAYMENT_LINK_STATUSES }).notNull().default("open"),
    orderId: text("order_id"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.mode, t.customerId], [customers.vendorId, customers.mode, customers.id]),
    tenantFk([t.vendorId, t.mode, t.contactId], [contacts.vendorId, contacts.mode, contacts.id]),
    tenantFk([t.vendorId, t.productId, t.mode, t.orderId], [orders.vendorId, orders.productId, orders.mode, orders.id]),
    isOneOf(t.status, PAYMENT_LINK_STATUSES),
    sha256HexCheck(t.tokenHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    check("payment_links_paid_order", sql`${t.status} <> 'paid' or ${t.orderId} is not null`),
  ],
);
