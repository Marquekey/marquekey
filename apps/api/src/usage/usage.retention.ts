import type { Db, Tx } from "@marquekey/db";
import { usageDailyPeaks, usageReports } from "@marquekey/db/usage";
import { vendors } from "@marquekey/db/vendors";
import { monthsBefore, SECONDS, secondsBefore, startOfUtcDay } from "@marquekey/platform/time";
import { sql } from "drizzle-orm";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps } from "../infra/context.ts";
import { isSettingKey, readSettings, readVendorSettings, type VendorKey } from "../infra/settings.ts";

const UNBILLED_PERIOD_STATUSES = ["open", "closing", "billing", "failed"];
const STALE_DAYS_KEY = "metering.staleAfterDays";

export async function unbilledMeteringStart(db: Db | Tx, vendorId: string): Promise<Date | null> {
  const [found] = await db.execute<{ present: boolean }>(
    sql`select to_regclass('public.usage_periods') is not null as present`,
  );
  if (!found?.present) {
    return null;
  }
  const statuses = sql.join(
    UNBILLED_PERIOD_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );
  const [row] = await db.execute<{ startsAt: Date | string | null }>(sql`
    select min(starts_at) as "startsAt" from usage_periods
    where status in (${statuses}) and vendor_id = ${vendorId}`);
  return row?.startsAt ? new Date(row.startsAt) : null;
}

async function staleDays(db: Db | Tx, vendorId: string): Promise<number> {
  if (!isSettingKey(STALE_DAYS_KEY)) {
    return 0;
  }
  const key = STALE_DAYS_KEY as VendorKey;
  return Number((await readVendorSettings(db, vendorId, [key]))[key]);
}

function earliest(...dates: (Date | null)[]): Date {
  return new Date(Math.min(...dates.flatMap((date) => (date === null ? [] : [date.getTime()]))));
}

export async function vendorUsageCutoff(db: Db | Tx, vendorId: string, now: Date): Promise<Date> {
  const { "usage.retentionMonths": months, "offline.requestMaxAgeSeconds": offlineSeconds } = await readVendorSettings(
    db,
    vendorId,
    ["usage.retentionMonths", "offline.requestMaxAgeSeconds"],
  );
  const floor = secondsBefore(now, offlineSeconds + (await staleDays(db, vendorId)) * SECONDS.day);
  return earliest(monthsBefore(now, months), floor, await unbilledMeteringStart(db, vendorId));
}

export async function compactUsageReports(deps: Pick<BaseDeps, "db" | "now">) {
  const settings = await readSettings(deps.db, ["usage.partitionsAheadMonths", "usage.purgeBatchSize"]);
  const batch = settings["usage.purgeBatchSize"];
  const now = deps.now();
  await deps.db.execute(
    sql`select ensure_month_partitions_at('usage_reports', ${settings["usage.partitionsAheadMonths"]}, ${now.toISOString()}::timestamptz)`,
  );
  const vendorIds = await deps.db.select({ id: vendors.id }).from(vendors);
  const cutoffs = new Map<string, Date>();
  for (const { id } of vendorIds) {
    cutoffs.set(id, await vendorUsageCutoff(deps.db, id, now));
  }
  let removed = 0;
  if (cutoffs.size > 0) {
    const oldest = earliest(...cutoffs.values());
    const dropped = await deps.db.execute<{ dropped: number }>(
      sql`select drop_month_partitions_before('usage_reports', ${oldest.toISOString()}::timestamptz) as dropped`,
    );
    removed += Number(dropped[0]?.dropped ?? 0);
  }
  for (const [vendorId, cutoff] of cutoffs) {
    removed += await inBatches(batch, () =>
      deps.db.transaction(async (tx) => {
        const deleted = await tx.execute(sql`
          delete from ${usageReports} where (id, reported_at) in (
            select id, reported_at from ${usageReports}
            where vendor_id = ${vendorId} and reported_at < ${cutoff.toISOString()}::timestamptz
            order by reported_at limit ${batch})
          returning 1`);
        return deleted.length;
      }),
    );
  }
  for (const [vendorId, cutoff] of cutoffs) {
    await inBatches(batch, () =>
      deps.db.transaction(async (tx) => {
        const deleted = await tx.execute(sql`
          delete from ${usageDailyPeaks} where ctid in (
            select ctid from ${usageDailyPeaks}
            where vendor_id = ${vendorId} and day < ${startOfUtcDay(cutoff).toISOString()}::timestamptz
            limit ${batch})
          returning 1`);
        return deleted.length;
      }),
    );
  }
  return removed;
}
