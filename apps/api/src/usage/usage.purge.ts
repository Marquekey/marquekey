import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { usageDailyPeaks, usageInvoiceItems, usagePeriods, usageReports } from "@marquekey/db/usage";
import { and, eq, sql } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "usage_daily_peaks",
    order: 20,
    run: async (tx, scope, limit) => {
      const where = and(
        eq(usageDailyPeaks.vendorId, scope.vendorId),
        isPurgedMode(usageDailyPeaks.mode, scope),
        scope.productId === null ? undefined : eq(usageDailyPeaks.productId, scope.productId),
      );
      const deleted = await tx.execute(
        sql`delete from ${usageDailyPeaks} where ctid in (select ctid from ${usageDailyPeaks} where ${where} limit ${limit}) returning 1`,
      );
      return deleted.length;
    },
  },
  {
    name: "usage_reports",
    order: 20,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        usageReports,
        usageReports.id,
        and(
          eq(usageReports.vendorId, scope.vendorId),
          isPurgedMode(usageReports.mode, scope),
          scope.productId === null ? undefined : eq(usageReports.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "usage_invoice_items",
    order: 21,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        usageInvoiceItems,
        usageInvoiceItems.id,
        and(
          eq(usageInvoiceItems.vendorId, scope.vendorId),
          isPurgedMode(usageInvoiceItems.mode, scope),
          scope.productId === null ? undefined : eq(usageInvoiceItems.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "usage_periods",
    order: 22,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        usagePeriods,
        usagePeriods.id,
        and(
          eq(usagePeriods.vendorId, scope.vendorId),
          isPurgedMode(usagePeriods.mode, scope),
          scope.productId === null ? undefined : eq(usagePeriods.productId, scope.productId),
        ),
        limit,
      ),
  },
];
