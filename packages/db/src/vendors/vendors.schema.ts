import { ne, sql } from "drizzle-orm";
import { check, integer, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  bothOrNeither,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  matches,
  tenantFk,
  tstz,
  vendorRef,
} from "../columns.ts";

export const VENDOR_STATUSES = [
  "active",
  "read_only",
  "restricted",
  "suspended",
  "moving",
  "deleting",
  "deleted",
] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];

export const VENDOR_KEK_STATUSES = ["active", "retiring", "lost", "destroyed"] as const;
export type VendorKekStatus = (typeof VENDOR_KEK_STATUSES)[number];

export const SLUG_PATTERN = "^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$";

export const vendors = pgTable(
  "vendors",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique("vendors_slug_key"),
    previousSlug: text("previous_slug").unique("vendors_previous_slug_key"),
    slugAliasUntil: tstz("slug_alias_until"),
    slugChangedAt: tstz("slug_changed_at"),
    status: text("status", { enum: VENDOR_STATUSES }).notNull().default("active"),
    regionKey: text("region_key"),
    deletionRequestedAt: tstz("deletion_requested_at"),
    reservedUntil: tstz("reserved_until"),
    movedToUrl: text("moved_to_url"),
    movedAt: tstz("moved_at"),
    reservedHosts: text("reserved_hosts").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [
    isOneOf(t.status, VENDOR_STATUSES),
    matches(t.slug, SLUG_PATTERN),
    matches(t.previousSlug, SLUG_PATTERN),
    bothOrNeither(t.previousSlug, t.slugAliasUntil),
  ],
);

export const vendorKek = pgTable(
  "vendor_kek",
  {
    vendorId: vendorRef(),
    version: integer("version").notNull(),
    wrappedDek: encrypted("wrapped_dek").notNull(),
    status: text("status", { enum: VENDOR_KEK_STATUSES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "vendor_kek_pk", columns: [t.vendorId, t.version] }),
    tenantFk([t.vendorId], [vendors.id]),
    encryptedCheck(t.wrappedDek),
    isOneOf(t.status, VENDOR_KEK_STATUSES),
    check("vendor_kek_version_positive", sql`${t.version} >= 1`),
    uniqueIndex("vendor_kek_one_active").on(t.vendorId).where(sql`${t.status} = 'active'`),
  ],
);

export const isNotDeletedVendor = ne(vendors.status, "deleted");
