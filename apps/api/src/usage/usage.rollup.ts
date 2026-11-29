import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { usagePeriods, usageRollupCursors } from "@marquekey/db/usage";
import { addDays, addHours, addMinutes } from "@marquekey/platform/time";
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { instanceSetting, readVendorSettings } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { documentLimits } from "../licenses/licenses.limits.ts";
import { evaluateLimitAlerts, evaluateMeterAlerts } from "./usage.alerts.ts";
import { recordAnomalies } from "./usage.anomalies.ts";
import { type DuePeriod, lastMeasuredValue, type RollupRun, recomputeBatch } from "./usage.rollup.batch.ts";
import {
  type DayValue,
  dailyTotals,
  dayDate,
  dayKey,
  isLive,
  periodDays,
  periodValues,
  reportWindow,
  wantedDays,
} from "./usage.rollup.days.ts";

export type PeriodRow = typeof usagePeriods.$inferSelect;
export type MeterRow = typeof usageMeters.$inferSelect;

interface CounterRef {
  vendorId: string;
  licenseId: string;
  key: string;
  receivedThrough: Date | null;
}

const CURSOR_OVERLAP_MINUTES = 5;
const ROLLUP_SETTINGS = [
  "metering.staleAfterDays",
  "metering.lateReportGraceHours",
  "metering.offlinePolicy",
  "metering.anomalyDropPercent",
] as const;

export async function includedOf(deps: Deps, tx: Tx, license: LicenseRow, meter: MeterRow): Promise<number> {
  return (await documentLimits(deps, tx, license))[meter.key] ?? meter.includedDefault ?? 0;
}

async function planIncludedOf(deps: Deps, tx: Tx, license: LicenseRow, meter: MeterRow): Promise<number | null> {
  return (await documentLimits(deps, tx, license))[meter.key] ?? null;
}

const receivedUntil = (through: Date | null) =>
  through === null ? sql.empty() : sql`and r.received_at <= ${through.toISOString()}::timestamptz`;

async function reportedDays(tx: Tx, ref: CounterRef, from: Date, to: Date) {
  const rows = await tx.execute<{ activationId: string; day: string; max: string; last: string }>(sql`
    select r.activation_id as "activationId", to_char(r.reported_at at time zone 'UTC', 'YYYY-MM-DD') as day,
      max((r.usage ->> ${ref.key})::numeric)::text as max,
      ((array_agg((r.usage ->> ${ref.key})::numeric order by r.reported_at desc, r.id desc))[1])::text as last
    from usage_reports r
    where r.vendor_id = ${ref.vendorId}
      and r.activation_id in (
        select id from activations where vendor_id = ${ref.vendorId} and license_id = ${ref.licenseId})
      and (r.usage ->> ${ref.key}) is not null
      and r.reported_at >= ${from.toISOString()}::timestamptz
      and r.reported_at < ${to.toISOString()}::timestamptz
      ${receivedUntil(ref.receivedThrough)}
    group by 1, 2`);
  const byActivation = new Map<string, Map<string, DayValue>>();
  for (const row of rows) {
    const days = byActivation.get(row.activationId) ?? new Map<string, DayValue>();
    days.set(row.day, { max: Number(row.max), last: Number(row.last) });
    byActivation.set(row.activationId, days);
  }
  return byActivation;
}

async function deactivationDays(tx: Tx, ref: CounterRef): Promise<Map<string, string>> {
  const rows = await tx.execute<{ id: string; deactivatedAt: Date | string; signedAt: Date | string | null }>(sql`
    select a.id, a.deactivated_at as "deactivatedAt", (
      select min((o.result ->> 'signedAt')::timestamptz) from offline_requests o
      where o.vendor_id = a.vendor_id and o.product_id = a.product_id and o.mode = a.mode
        and o.kind = 'deactivation' and o.result ->> 'activationId' = a.id
    ) as "signedAt"
    from ${activations} a
    where a.vendor_id = ${ref.vendorId} and a.license_id = ${ref.licenseId} and a.deactivated_at is not null`);
  return new Map(
    rows.map((row) => {
      const deactivatedAt = new Date(row.deactivatedAt);
      const signedAt = row.signedAt === null ? deactivatedAt : new Date(row.signedAt);
      return [row.id, dayKey(signedAt < deactivatedAt ? signedAt : deactivatedAt)];
    }),
  );
}

async function computedDays(tx: Tx, ref: CounterRef, days: readonly string[], staleDays: number) {
  const window = reportWindow(days, staleDays);
  if (window === null) {
    return new Map<string, number>();
  }
  const reported = await reportedDays(tx, ref, window.from, window.to);
  return dailyTotals(days, reported, await deactivationDays(tx, ref), staleDays);
}

async function hasReports(tx: Tx, ref: CounterRef, days: readonly string[]): Promise<boolean> {
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) {
    return false;
  }
  const [row] = await tx.execute<{ found: boolean }>(sql`
    select exists (
      select 1 from usage_reports r
      where r.vendor_id = ${ref.vendorId}
        and r.activation_id in (
          select id from activations where vendor_id = ${ref.vendorId} and license_id = ${ref.licenseId})
        and (r.usage ->> ${ref.key}) is not null
        and r.reported_at >= ${dayDate(first).toISOString()}::timestamptz
        and r.reported_at < ${addDays(dayDate(last), 1).toISOString()}::timestamptz
        ${receivedUntil(ref.receivedThrough)}
    ) as found`);
  return row?.found === true;
}

async function hasOfflineActivation(tx: Tx, ref: CounterRef, period: Pick<PeriodRow, "startsAt" | "endsAt">) {
  const [row] = await tx.execute<{ found: boolean }>(sql`
    select exists (
      select 1 from ${activations} a
      where a.vendor_id = ${ref.vendorId} and a.license_id = ${ref.licenseId} and a.is_offline
        and a.first_seen_at < ${period.endsAt.toISOString()}::timestamptz
        and (a.deactivated_at is null or a.deactivated_at > ${period.startsAt.toISOString()}::timestamptz)
    ) as found`);
  return row?.found === true;
}

export async function recomputePeriod(
  tx: Tx,
  period: PeriodRow,
  input: {
    key: string;
    days: readonly string[] | null;
    now: Date;
    included: number | null;
    receivedThrough?: Date;
  },
): Promise<PeriodRow> {
  const settings = await readVendorSettings(tx, period.vendorId, ["metering.staleAfterDays", "metering.offlinePolicy"]);
  const ref = {
    vendorId: period.vendorId,
    licenseId: period.licenseId,
    key: input.key,
    receivedThrough: input.receivedThrough ?? null,
  };
  const all = periodDays(period, input.now);
  const computed = await computedDays(tx, ref, wantedDays(all, input.days), settings["metering.staleAfterDays"]);
  const reported = await hasReports(tx, ref, all);
  const offline = !reported && (await hasOfflineActivation(tx, ref, period));
  const carries = offline && settings["metering.offlinePolicy"] !== "skip";
  const facts = {
    computed,
    hasReports: reported,
    hasOfflineActivation: offline,
    lastMeasured: carries ? await lastMeasuredValue(tx, period) : 0,
  };
  const values = periodValues(period, { all, included: input.included, facts });
  const [updated] = await tx
    .update(usagePeriods)
    .set(values)
    .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
    .returning();
  return updated ?? period;
}

async function touchedDays(db: Db, vendorId: string, since: Date, until: Date) {
  const rows = await db.execute<{ licenseId: string; day: string }>(sql`
    select a.license_id as "licenseId", to_char(r.reported_at at time zone 'UTC', 'YYYY-MM-DD') as day
    from usage_reports r
    join activations a on a.vendor_id = r.vendor_id and a.id = r.activation_id
    where r.vendor_id = ${vendorId}
      and r.received_at > ${since.toISOString()}::timestamptz
      and r.received_at <= ${until.toISOString()}::timestamptz
    group by 1, 2`);
  const touched = new Map<string, Set<string>>();
  for (const row of rows) {
    touched.set(row.licenseId, (touched.get(row.licenseId) ?? new Set<string>()).add(row.day));
  }
  return touched;
}

function affectedDays(
  period: PeriodRow,
  touched: Map<string, Set<string>> | null,
  window: { recent: readonly string[]; staleDays: number; now: Date },
): string[] | null {
  if (touched === null) {
    return null;
  }
  const wanted = new Set(window.recent);
  for (const day of touched.get(period.licenseId) ?? []) {
    for (let ahead = 0; ahead <= window.staleDays; ahead += 1) {
      wanted.add(dayKey(addDays(dayDate(day), ahead)));
    }
  }
  return periodDays(period, window.now).filter((day) => wanted.has(day));
}

export function settlePeriod(tx: Tx, row: { period: PeriodRow; meter: MeterRow }, graceHours: number, now: Date) {
  return recomputePeriod(tx, row.period, {
    key: row.meter.key,
    days: null,
    now,
    included: null,
    receivedThrough: addHours(row.period.endsAt, graceHours),
  });
}

export async function lockedPeriod(tx: Tx, id: string, status?: PeriodRow["status"]) {
  const [row] = await tx
    .select({ period: usagePeriods, meter: usageMeters, license: licenses })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .where(and(eq(usagePeriods.id, id), status ? eq(usagePeriods.status, status) : undefined))
    .for("update", { of: usagePeriods });
  return row;
}

async function recomputeLive(
  deps: Deps,
  id: string,
  input: { days: string[] | null; graceEnd: Date; now: Date; refresh: boolean },
) {
  await deps.db.transaction(async (tx) => {
    const row = await lockedPeriod(tx, id);
    if (!row || !isLive(row.period, input.graceEnd)) {
      return;
    }
    const inPeriod = input.now < row.period.endsAt;
    const included = input.refresh && inPeriod ? await planIncludedOf(deps, tx, row.license, row.meter) : null;
    const period = await recomputePeriod(tx, row.period, {
      key: row.meter.key,
      days: input.days,
      now: input.now,
      included,
    });
    const scope = { period, meter: row.meter, license: row.license, now: input.now };
    const checked = await recordAnomalies(deps, tx, scope);
    await evaluateMeterAlerts(deps, tx, { ...scope, period: checked });
  });
}

export async function rollupVendor(deps: Deps, vendorId: string): Promise<number> {
  const now = deps.now();
  const settings = await readVendorSettings(deps.db, vendorId, ROLLUP_SETTINGS);
  const batchSize = await instanceSetting(deps.db, "usage.rollupBatchSize");
  const staleDays = settings["metering.staleAfterDays"];
  const graceEnd = addHours(now, -settings["metering.lateReportGraceHours"]);
  const [cursor] = await deps.db
    .select({ receivedThrough: usageRollupCursors.receivedThrough })
    .from(usageRollupCursors)
    .where(eq(usageRollupCursors.vendorId, vendorId));
  const touched = cursor
    ? await touchedDays(deps.db, vendorId, addMinutes(cursor.receivedThrough, -CURSOR_OVERLAP_MINUTES), now)
    : null;
  const recent = periodDays({ startsAt: addDays(now, -staleDays), endsAt: addDays(now, 1) }, now);
  const periods = await deps.db
    .select()
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, vendorId),
        or(eq(usagePeriods.status, "open"), and(eq(usagePeriods.status, "closing"), gt(usagePeriods.endsAt, graceEnd))),
      ),
    );
  const due = periods
    .flatMap((period): DuePeriod[] => {
      const days = affectedDays(period, touched, { recent, staleDays, now });
      if (days !== null && days.length === 0) {
        return [];
      }
      return [{ period, days, refresh: touched === null || touched.has(period.licenseId) }];
    })
    .sort((a, b) => a.period.licenseId.localeCompare(b.period.licenseId) || a.period.id.localeCompare(b.period.id));
  const run: RollupRun = {
    vendorId,
    now,
    graceEnd,
    staleDays,
    offlinePolicy: settings["metering.offlinePolicy"],
    dropPercent: settings["metering.anomalyDropPercent"],
  };
  let recomputed = 0;
  let failed = false;
  for (let from = 0; from < due.length; from += batchSize) {
    const batch = due.slice(from, from + batchSize);
    let single: readonly DuePeriod[];
    try {
      single = await recomputeBatch(deps, batch, run);
      recomputed += batch.length - single.length;
    } catch (error) {
      deps.log("usage.periods.rollup_batch_failed", { vendorId, periods: batch.length, ...failureOf(error) });
      single = batch;
    }
    for (const { period, days, refresh } of single) {
      try {
        await recomputeLive(deps, period.id, { days, graceEnd, now, refresh });
        recomputed += 1;
      } catch (error) {
        failed = true;
        deps.log("usage.periods.rollup_failed", { vendorId, periodId: period.id, ...failureOf(error) });
      }
    }
  }
  const limitsOk = await evaluateLimitAlerts(deps, vendorId, touched === null ? null : [...touched.keys()], now);
  if (failed || !limitsOk) {
    return recomputed;
  }
  await deps.db
    .insert(usageRollupCursors)
    .values({ vendorId, receivedThrough: now, updatedAt: now })
    .onConflictDoUpdate({ target: usageRollupCursors.vendorId, set: { receivedThrough: now, updatedAt: now } });
  return recomputed;
}

export async function vendorsWithPeriods(db: Db, statuses: readonly PeriodRow["status"][]): Promise<string[]> {
  const rows = await db
    .selectDistinct({ vendorId: usagePeriods.vendorId })
    .from(usagePeriods)
    .where(inArray(usagePeriods.status, [...statuses]));
  return rows.map((row) => row.vendorId);
}
