import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  productRef,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { HOSTNAME_PATTERN } from "../domains/domains.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const PRODUCT_HOST_SOURCES = ["installer", "txt", "external"] as const;
export type ProductHostSource = (typeof PRODUCT_HOST_SOURCES)[number];

export const productHosts = pgTable(
  "product_hosts",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: text("mode"),
    resellerId: resellerRef(),
    host: text("host").notNull(),
    source: text("source", { enum: PRODUCT_HOST_SOURCES }).notNull(),
    verificationToken: text("verification_token").notNull(),
    verifiedAt: tstz("verified_at"),
    lastCheckedAt: tstz("last_checked_at"),
    failedChecks: integer("failed_checks").notNull().default(0),
    aliasUntil: tstz("alias_until"),
    retiredAt: tstz("retired_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId),
    unique("product_hosts_vendor_product_mode_tk").on(t.vendorId, t.productId, t.mode, t.id),
    unique("product_hosts_vendor_product_host").on(t.vendorId, t.productId, t.host),
    uniqueIndex("product_hosts_serving_host")
      .on(t.host)
      .where(sql`${t.verifiedAt} is not null or ${t.aliasUntil} is not null`),
    modeCheck(t.mode),
    check("product_hosts_failed_checks", sql`${t.failedChecks} >= 0`),
    check("product_hosts_retired_alias", sql`${t.retiredAt} is null or ${t.aliasUntil} is not null`),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.source, PRODUCT_HOST_SOURCES),
    check("product_hosts_reseller_mode", sql`${t.resellerId} is null or ${t.mode} is not null`),
    matches(t.host, HOSTNAME_PATTERN),
  ],
);
