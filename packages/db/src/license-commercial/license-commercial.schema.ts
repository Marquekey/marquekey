import { sql } from "drizzle-orm";
import { bigint, check, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  productRef,
  tenantFk,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { paymentProviders } from "../providers/providers.schema.ts";
import { storePlans } from "../store-pricing/store-pricing.schema.ts";
import { CURRENCY_PATTERN, INTERVALS, type Interval } from "../store-settings/store-settings.schema.ts";
import { SLUG_PATTERN, vendors } from "../vendors/vendors.schema.ts";

export const LICENSE_CHANNELS = ["sales", "store", "trial", "provider"] as const;
export type LicenseChannel = (typeof LICENSE_CHANNELS)[number];

export type CommercialAddons = { limit?: Record<string, number>; instances?: number };

export const licenseCommercial = pgTable(
  "license_commercial",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    channel: text("channel", { enum: LICENSE_CHANNELS }).notNull(),
    providerId: text("provider_id"),
    supportLevelKey: text("support_level_key").notNull(),
    priceAmount: bigint("price_amount", { mode: "number" }),
    currency: text("currency").notNull(),
    interval: text("interval", { enum: INTERVALS }).$type<Interval>(),
    supportAmount: bigint("support_amount", { mode: "number" }).notNull().default(0),
    addons: jsonb("addons").$type<CommercialAddons>().notNull().default({}),
    storePlanId: text("store_plan_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "license_commercial_pk", columns: [t.vendorId, t.productId, t.mode, t.licenseId] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ).onDelete("cascade"),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.storePlanId],
      [storePlans.vendorId, storePlans.productId, storePlans.mode, storePlans.id],
    ),
    tenantFk(
      [t.vendorId, t.mode, t.providerId],
      [paymentProviders.vendorId, paymentProviders.mode, paymentProviders.id],
    ),
    isOneOf(t.channel, LICENSE_CHANNELS),
    isOneOf(t.interval, INTERVALS),
    matches(t.currency, CURRENCY_PATTERN),
    matches(t.supportLevelKey, SLUG_PATTERN),
    check("license_commercial_provider", sql`(${t.channel} = 'provider') = (${t.providerId} is not null)`),
    check(
      "license_commercial_amounts",
      sql`${t.supportAmount} >= 0 and (${t.priceAmount} is null or ${t.priceAmount} >= 0)`,
    ),
  ],
);
