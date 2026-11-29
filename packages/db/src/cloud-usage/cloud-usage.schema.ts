import { sql } from "drizzle-orm";
import { bigint, check, date, integer, jsonb, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { isOneOf, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const OPERATOR_COST_COMPONENTS = [
  "postgres",
  "compute",
  "egress",
  "email",
  "stripe_fees",
  "tls",
  "other",
] as const;
export type OperatorCostComponent = (typeof OPERATOR_COST_COMPONENTS)[number];

export const activeLicenseSnapshots = pgTable(
  "active_license_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    vendorId: vendorRef(),
    day: date("day", { mode: "string" }).notNull(),
    productId: text("product_id"),
    activeLicenses: integer("active_licenses").notNull(),
    computedAt: tstz("computed_at").notNull().defaultNow(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId),
    unique("active_license_snapshots_vendor_day_product").on(t.vendorId, t.day, t.productId).nullsNotDistinct(),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    check("active_license_snapshots_not_negative", sql`${t.activeLicenses} >= 0`),
  ],
);

export const operatorCostSnapshots = pgTable(
  "operator_cost_snapshots",
  {
    day: date("day", { mode: "string" }).notNull(),
    component: text("component", { enum: OPERATOR_COST_COMPONENTS }).notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    units: jsonb("units").$type<Record<string, number>>().notNull().default({}),
    source: text("source").notNull(),
  },
  (t) => [
    primaryKey({ name: "operator_cost_snapshots_pk", columns: [t.day, t.component] }),
    isOneOf(t.component, OPERATOR_COST_COMPONENTS),
    check("operator_cost_snapshots_amount_not_negative", sql`${t.amountCents} >= 0`),
  ],
);
