import { sql } from "drizzle-orm";
import { jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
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
  vendorRef,
} from "../../columns.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { resellers } from "../../resellers/resellers.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const EMISSION_REPORT_SOURCES = ["generated", "uploaded", "pulled"] as const;
export type EmissionReportSource = (typeof EMISSION_REPORT_SOURCES)[number];

export const EMISSION_REPORT_STATUSES = ["valid", "invalid", "superseded"] as const;
export type EmissionReportStatus = (typeof EMISSION_REPORT_STATUSES)[number];

export const EMISSION_REPORT_PERIOD_PATTERN = "^[0-9]{4}-(0[1-9]|1[0-2])$";

export const emissionReports = pgTable(
  "emission_reports",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: text("reseller_id").notNull(),
    period: text("period").notNull(),
    token: text("token").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    issuerKid: text("issuer_kid").notNull(),
    verifiedAt: tstz("verified_at"),
    source: text("source", { enum: EMISSION_REPORT_SOURCES }).notNull(),
    status: text("status", { enum: EMISSION_REPORT_STATUSES }).notNull(),
    failureCode: text("failure_code"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    matches(t.period, EMISSION_REPORT_PERIOD_PATTERN),
    isOneOf(t.source, EMISSION_REPORT_SOURCES),
    isOneOf(t.status, EMISSION_REPORT_STATUSES),
    uniqueIndex("emission_reports_one_valid").on(t.resellerId, t.period).where(sql`${t.status} = 'valid'`),
  ],
);
