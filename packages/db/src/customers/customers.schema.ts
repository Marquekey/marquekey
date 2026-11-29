import { sql } from "drizzle-orm";
import { pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { apiKeys } from "../api-keys/api-keys.schema.ts";
import {
  bothOrNeither,
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  resellerRef,
  resellerScope,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { LOCALE_PATTERN } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const PORTAL_ROLES = ["viewer", "manager"] as const;
export type PortalRole = (typeof PORTAL_ROLES)[number];

export const customers = pgTable(
  "customers",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    resellerProductId: text("reseller_product_id"),
    resellerScope: resellerScope(),
    name: text("name").notNull(),
    externalRef: text("external_ref"),
    notes: text("notes"),
    creatorApiKeyId: text("api_key_id"),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    unique("customers_vendor_mode_scope_tk").on(t.vendorId, t.mode, t.resellerScope, t.id),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.resellerProductId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    bothOrNeither(t.resellerId, t.resellerProductId),
    tenantFk([t.vendorId, t.mode, t.creatorApiKeyId], [apiKeys.vendorId, apiKeys.mode, apiKeys.id]),
    uniqueIndex("customers_scope_external_ref")
      .on(t.vendorId, t.mode, t.resellerScope, t.externalRef)
      .where(sql`${t.externalRef} is not null`),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    customerId: text("customer_id").notNull(),
    email: text("email").notNull(),
    name: text("name"),
    locale: text("locale").notNull(),
    portalRole: text("portal_role", { enum: PORTAL_ROLES }).notNull().default("viewer"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.mode, t.customerId], [customers.vendorId, customers.mode, customers.id]),
    isOneOf(t.portalRole, PORTAL_ROLES),
    matches(t.locale, LOCALE_PATTERN),
    uniqueIndex("contacts_customer_email").on(t.vendorId, t.mode, t.customerId, sql`lower(${t.email})`),
  ],
);
