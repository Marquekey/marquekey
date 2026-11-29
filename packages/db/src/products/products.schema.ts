import { boolean, type PgTableExtraConfigValue, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { stripeConnections } from "../stripe/stripe.schema.ts";
import { issuerKeys, roots } from "../trust/trust.schema.ts";
import { LOCALE_PATTERN } from "../users/users.schema.ts";
import { SLUG_PATTERN, vendors } from "../vendors/vendors.schema.ts";

export const SALE_MODES = ["sales_led", "self_service", "hybrid"] as const;
export type SaleMode = (typeof SALE_MODES)[number];

export const TRUST_MODES = ["simple", "chain"] as const;
export type TrustMode = (typeof TRUST_MODES)[number];

export const products = pgTable(
  "products",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    defaultLocale: text("default_locale").notNull(),
    srcUrl: text("src_url"),
    hostnameReporting: boolean("hostname_reporting").notNull().default(true),
    labelsReporting: boolean("labels_reporting").notNull().default(true),
    customerNameInDocument: boolean("customer_name_in_document").notNull().default(false),
    saleMode: text("sale_mode", { enum: SALE_MODES }).notNull().default("sales_led"),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    unique("products_vendor_id_slug").on(t.vendorId, t.slug),
    isOneOf(t.saleMode, SALE_MODES),
    matches(t.slug, SLUG_PATTERN),
    matches(t.defaultLocale, LOCALE_PATTERN),
  ],
);

export const productModes = pgTable(
  "product_modes",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    trustMode: text("trust_mode", { enum: TRUST_MODES }).notNull().default("simple"),
    rootId: text("root_id"),
    activeIssuerKid: text("active_issuer_kid"),
    stripeConnectionId: text("stripe_connection_id"),
    wentLiveAt: tstz("went_live_at"),
    packageGeneratedAt: tstz("package_generated_at"),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "product_modes_pk", columns: [t.vendorId, t.productId, t.mode] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode, t.rootId], [roots.vendorId, roots.productId, roots.mode, roots.id]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.activeIssuerKid],
      [issuerKeys.vendorId, issuerKeys.productId, issuerKeys.mode, issuerKeys.kid],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.stripeConnectionId],
      [stripeConnections.vendorId, stripeConnections.mode, stripeConnections.id],
    ),
    isOneOf(t.trustMode, TRUST_MODES),
  ],
);
