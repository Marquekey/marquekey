import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { usageDailyPeaks, usageInvoiceItems, usagePeriods, usageReports } from "../usage/usage.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";
import type { UsageMeterRow } from "./meters.factory.ts";
import type { StripeConnectionRow } from "./stripe.factory.ts";

export type UsageReportRow = typeof usageReports.$inferInsert;

const FIXTURE_REPORTED_AT = new Date("2026-01-01T00:00:00Z");

export const makeUsageReport = defineFactory<UsageReportRow, { activationId: string } & Partial<UsageReportRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "urp_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    reportedAt: FIXTURE_REPORTED_AT,
    receivedAt: FIXTURE_REPORTED_AT,
    source: "online",
    usage: { servers: 3 },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    const db = drizzle(ctx.sql);
    await db.insert(usageReports).values(row);
    const day = new Date(row.reportedAt);
    day.setUTCHours(0, 0, 0, 0);
    const peaks = Object.entries(row.usage).map(([key, value]) => ({
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      resellerId: ctx.tenant.resellerId ?? null,
      activationId: row.activationId,
      key,
      day,
      peak: String(value),
    }));
    if (peaks.length > 0) {
      await db
        .insert(usageDailyPeaks)
        .values(peaks)
        .onConflictDoUpdate({
          target: [
            usageDailyPeaks.vendorId,
            usageDailyPeaks.mode,
            usageDailyPeaks.activationId,
            usageDailyPeaks.key,
            usageDailyPeaks.day,
          ],
          set: { peak: sql`greatest(${usageDailyPeaks.peak}, excluded.peak)` },
        });
    }
  },
});

export type UsagePeriodRow = typeof usagePeriods.$inferInsert;
export type UsageInvoiceItemRow = typeof usageInvoiceItems.$inferInsert;

export const makeUsagePeriod = defineFactory<
  UsagePeriodRow,
  { license: LicenseRow; meter: UsageMeterRow } & Partial<UsagePeriodRow>
>({
  build: (ctx, { license, meter, ...overrides }) => ({
    id: fixtureId(ctx.random, "upd_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    meterId: meter.id,
    startsAt: new Date("2026-01-01T00:00:00Z"),
    endsAt: new Date("2026-02-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(usagePeriods).values(row);
  },
});

export const makeUsageInvoiceItem = defineFactory<
  UsageInvoiceItemRow,
  { period: UsagePeriodRow; connection: StripeConnectionRow } & Partial<UsageInvoiceItemRow>
>({
  build: (ctx, { period, connection, ...overrides }) => ({
    id: fixtureId(ctx.random, "uii_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    usagePeriodId: period.id,
    stripeConnectionId: connection.id,
    stripeInvoiceId: `in_${ctx.random.bytes(8).toString("hex")}`,
    stripeInvoiceItemId: `ii_${ctx.random.bytes(8).toString("hex")}`,
    amount: 1000,
    currency: "usd",
    units: 2,
    kind: "separate_invoice",
    idempotencyKey: `marquekey_usage_${ctx.random.bytes(8).toString("hex")}`,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(usageInvoiceItems).values(row);
  },
});
