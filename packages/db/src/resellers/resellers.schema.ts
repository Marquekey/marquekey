import { sql } from "drizzle-orm";
import { index, jsonb, type PgTableExtraConfigValue, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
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
import { plans } from "../plans/plans.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const RESELLER_TOPOLOGIES = ["tenant", "server"] as const;
export type ResellerTopology = (typeof RESELLER_TOPOLOGIES)[number];

export const RESELLER_STATUSES = ["pending_certificate", "active", "suspended", "ended"] as const;
export type ResellerStatus = (typeof RESELLER_STATUSES)[number];

export const RESELLER_VENDOR_ACCESS = ["aggregate", "full"] as const;
export type ResellerVendorAccess = (typeof RESELLER_VENDOR_ACCESS)[number];

export const resellers = pgTable(
  "resellers",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    topology: text("topology", { enum: RESELLER_TOPOLOGIES }).notNull(),
    status: text("status", { enum: RESELLER_STATUSES }).notNull(),
    vendorAccess: text("vendor_access", { enum: RESELLER_VENDOR_ACCESS }).notNull(),
    ceiling: jsonb("ceiling").$type<Record<string, unknown>>().notNull(),
    planId: text("plan_id"),
    srcHostId: text("src_host_id"),
    contactEmail: text("contact_email").notNull(),
    exchangeTokenHash: sha256Hex("exchange_token_hash"),
    reportPullUrl: text("report_pull_url"),
    reportPullKeyEnc: encrypted("report_pull_key_enc"),
    paidThroughAt: tstz("paid_through_at"),
    renewalRequestedAt: tstz("renewal_requested_at"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("resellers_vendor_mode_tk").on(t.vendorId, t.mode, t.id),
    unique("resellers_vendor_tk").on(t.vendorId, t.id),
    unique("resellers_vendor_product_mode_slug").on(t.vendorId, t.productId, t.mode, t.slug),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
    isOneOf(t.topology, RESELLER_TOPOLOGIES),
    isOneOf(t.status, RESELLER_STATUSES),
    isOneOf(t.vendorAccess, RESELLER_VENDOR_ACCESS),
    sha256HexCheck(t.exchangeTokenHash),
    uniqueIndex("resellers_exchange_token_hash").on(t.exchangeTokenHash).where(sql`${t.exchangeTokenHash} is not null`),
    index("resellers_renewal_requested").on(t.renewalRequestedAt).where(sql`${t.renewalRequestedAt} is not null`),
    encryptedCheck(t.reportPullKeyEnc),
  ],
);
