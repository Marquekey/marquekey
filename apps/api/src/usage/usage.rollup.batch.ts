import type { Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { usagePeriods } from "@marquekey/db/usage";
import { addDays } from "@marquekey/platform/time";
import { and, asc, desc, eq, getTableColumns, gte, inArray, lt, sql } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { documentLimitsOf } from "../licenses/licenses.limits.ts";
import { evaluateMeterAlerts, meterAlertRules } from "./usage.alerts.ts";
import { anomalyCandidates, appendAnomalies, type EpochConflict, epochConflictOf } from "./usage.anomalies.ts";
import {
  dailyTotals,
  dayDate,
  dayKey,
  isLive,
  type PeriodFacts,
  type PeriodValues,
  periodDays,
  periodValues,
  type ReportedDays,
  reportWindow,
  wantedDays,
} from "./usage.rollup.days.ts";

type PeriodRow = typeof usagePeriods.$inferSelect;
type MeterRow = typeof usageMeters.$inferSelect;

export interface RollupRun {
  vendorId: string;
  now: Date;
  graceEnd: Date;
  staleDays: number;
  offlinePolicy: "carry_last" | "skip";
  dropPercent: number;
}

export interface DuePeriod {
  period: PeriodRow;
  days: string[] | null;
  refresh: boolean;
}

interface Work {
  period: PeriodRow;
  meter: MeterRow;
  license: LicenseRow;
  all: string[];
  wanted: string[];
  refresh: boolean;
}

interface Window {
  ref: string;
  licenseId: string;
  key?: string;
  starts: string;
  ends: string;
}

const records = (rows: readonly unknown[]) => sql`${JSON.stringify(rows)}::jsonb`;
const pairKey = (licenseId: string, key: string) => `${licenseId}\u0000${key}`;

function bounds(windows: readonly Window[]) {
  const starts = windows.map((window) => window.starts).sort();
  const ends = windows.map((window) => window.ends).sort();
  return { from: starts[0] ?? "", to: ends.at(-1) ?? "" };
}

function lockedBatch(tx: Tx, vendorId: string, ids: readonly string[]) {
  return tx
    .select({ period: usagePeriods, meter: usageMeters, license: licenses })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .where(and(eq(usagePeriods.vendorId, vendorId), inArray(usagePeriods.id, [...ids])))
    .orderBy(usagePeriods.id)
    .for("update", { of: usagePeriods, skipLocked: true });
}

async function reportedDaysOf(tx: Tx, vendorId: string, windows: readonly Window[]) {
  const reported = new Map<string, ReportedDays>();
  if (windows.length === 0) {
    return reported;
  }
  const { from, to } = bounds(windows);
  const rows = await tx.execute<{ ref: string; activationId: string; day: string; max: string; last: string }>(sql`
    select q.ref, r.activation_id as "activationId", to_char(r.reported_at at time zone 'UTC', 'YYYY-MM-DD') as day,
      max((r.usage ->> q.key)::numeric)::text as max,
      ((array_agg((r.usage ->> q.key)::numeric order by r.reported_at desc, r.id desc))[1])::text as last
    from jsonb_to_recordset(${records(windows)}) as q(ref text, "licenseId" text, key text, starts timestamptz, ends timestamptz)
    join ${activations} a on a.vendor_id = ${vendorId} and a.license_id = q."licenseId"
    join usage_reports r on r.vendor_id = ${vendorId} and r.activation_id = a.id
    where (r.usage ->> q.key) is not null
      and r.reported_at >= q.starts and r.reported_at < q.ends
      and r.reported_at >= ${from}::timestamptz and r.reported_at < ${to}::timestamptz
    group by 1, 2, 3`);
  for (const row of rows) {
    const byActivation = reported.get(row.ref) ?? new Map();
    const days = byActivation.get(row.activationId) ?? new Map();
    days.set(row.day, { max: Number(row.max), last: Number(row.last) });
    byActivation.set(row.activationId, days);
    reported.set(row.ref, byActivation);
  }
  return reported;
}

async function deactivationDaysOf(tx: Tx, vendorId: string, licenseIds: readonly string[]) {
  const cutoffs = new Map<string, Map<string, string>>();
  if (licenseIds.length === 0) {
    return cutoffs;
  }
  const rows = await tx.execute<{
    licenseId: string;
    id: string;
    deactivatedAt: Date | string;
    signedAt: Date | string | null;
  }>(sql`
    select a.license_id as "licenseId", a.id, a.deactivated_at as "deactivatedAt", (
      select min((o.result ->> 'signedAt')::timestamptz) from offline_requests o
      where o.vendor_id = a.vendor_id and o.product_id = a.product_id and o.mode = a.mode
        and o.kind = 'deactivation' and o.result ->> 'activationId' = a.id
    ) as "signedAt"
    from ${activations} a
    where a.vendor_id = ${vendorId} and a.deactivated_at is not null
      and a.license_id in (select jsonb_array_elements_text(${records(licenseIds)}))`);
  for (const row of rows) {
    const deactivatedAt = new Date(row.deactivatedAt);
    const signedAt = row.signedAt === null ? deactivatedAt : new Date(row.signedAt);
    const byActivation = cutoffs.get(row.licenseId) ?? new Map<string, string>();
    byActivation.set(row.id, dayKey(signedAt < deactivatedAt ? signedAt : deactivatedAt));
    cutoffs.set(row.licenseId, byActivation);
  }
  return cutoffs;
}

async function withReportsOf(tx: Tx, vendorId: string, windows: readonly Window[]): Promise<Set<string>> {
  if (windows.length === 0) {
    return new Set();
  }
  const { from, to } = bounds(windows);
  const rows = await tx.execute<{ ref: string }>(sql`
    select distinct q.ref
    from jsonb_to_recordset(${records(windows)}) as q(ref text, "licenseId" text, key text, starts timestamptz, ends timestamptz)
    join ${activations} a on a.vendor_id = ${vendorId} and a.license_id = q."licenseId"
    where exists (
      select 1 from usage_reports r
      where r.vendor_id = ${vendorId} and r.activation_id = a.id
        and (r.usage ->> q.key) is not null
        and r.reported_at >= q.starts and r.reported_at < q.ends
        and r.reported_at >= ${from}::timestamptz and r.reported_at < ${to}::timestamptz
    )`);
  return new Set(rows.map((row) => row.ref));
}

async function withOfflineActivationOf(tx: Tx, vendorId: string, windows: readonly Window[]): Promise<Set<string>> {
  if (windows.length === 0) {
    return new Set();
  }
  const rows = await tx.execute<{ ref: string }>(sql`
    select q.ref
    from jsonb_to_recordset(${records(windows)}) as q(ref text, "licenseId" text, starts timestamptz, ends timestamptz)
    where exists (
      select 1 from ${activations} a
      where a.vendor_id = ${vendorId} and a.license_id = q."licenseId" and a.is_offline
        and a.first_seen_at < q.ends
        and (a.deactivated_at is null or a.deactivated_at > q.starts)
    )`);
  return new Set(rows.map((row) => row.ref));
}

export async function lastMeasuredValue(tx: Tx, period: PeriodRow): Promise<number> {
  const [previous] = await tx
    .select({ observedMax: usagePeriods.observedMax })
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, period.vendorId),
        eq(usagePeriods.licenseId, period.licenseId),
        eq(usagePeriods.meterId, period.meterId),
        lt(usagePeriods.startsAt, period.startsAt),
        eq(usagePeriods.estimated, false),
      ),
    )
    .orderBy(desc(usagePeriods.startsAt))
    .limit(1);
  return previous?.observedMax ?? 0;
}

async function staleActivationsOf(tx: Tx, vendorId: string, pairs: readonly object[], cutoff: string) {
  const stale = new Map<string, string[]>();
  if (pairs.length === 0) {
    return stale;
  }
  const rows = await tx.execute<{ licenseId: string; key: string; id: string }>(sql`
    select q."licenseId", q.key, a.id
    from jsonb_to_recordset(${records(pairs)}) as q("licenseId" text, key text)
    join ${activations} a on a.vendor_id = ${vendorId} and a.license_id = q."licenseId"
    where a.status = 'active'
      and a.last_signature_at >= ${cutoff}::timestamptz
      and exists (
        select 1 from usage_reports r
        where r.vendor_id = a.vendor_id and r.activation_id = a.id and (r.usage ->> q.key) is not null)
      and not exists (
        select 1 from usage_reports r
        where r.vendor_id = a.vendor_id and r.activation_id = a.id and (r.usage ->> q.key) is not null
          and r.reported_at >= ${cutoff}::timestamptz)
    order by q."licenseId", q.key, a.id`);
  for (const row of rows) {
    const key = pairKey(row.licenseId, row.key);
    stale.set(key, [...(stale.get(key) ?? []), row.id]);
  }
  return stale;
}

async function epochConflictsOf(tx: Tx, vendorId: string, work: readonly Work[]) {
  const licenseIds = [...new Set(work.map((item) => item.period.licenseId))];
  const from = new Date(Math.min(...work.map((item) => item.period.startsAt.getTime())));
  const to = new Date(Math.max(...work.map((item) => item.period.endsAt.getTime())));
  const rows = await tx
    .select({ licenseId: events.licenseId, at: events.at, data: events.data })
    .from(events)
    .where(
      and(
        eq(events.vendorId, vendorId),
        inArray(events.licenseId, licenseIds),
        eq(events.action, "activation.epoch_conflict"),
        gte(events.at, from),
        lt(events.at, to),
      ),
    )
    .orderBy(asc(events.at), asc(events.id));
  return (period: PeriodRow): EpochConflict[] =>
    rows
      .filter((row) => row.licenseId === period.licenseId && row.at >= period.startsAt && row.at < period.endsAt)
      .map((row) => epochConflictOf(row.data));
}

async function writeValues(tx: Tx, vendorId: string, values: ReadonlyMap<string, PeriodValues>) {
  if (values.size === 0) {
    return new Map<string, PeriodRow>();
  }
  const rows = [...values].map(([id, value]) => ({ id, ...value }));
  const updated = await tx
    .update(usagePeriods)
    .set({
      daily: sql`v.daily`,
      observedMax: sql`v."observedMax"`,
      estimated: sql`v.estimated`,
      included: sql`v.included`,
      overageUnits: sql`v."overageUnits"`,
    })
    .from(
      sql`jsonb_to_recordset(${records(rows)}) as v(id text, daily jsonb, "observedMax" numeric, estimated boolean, included numeric, "overageUnits" numeric)`,
    )
    .where(and(eq(usagePeriods.vendorId, vendorId), sql`${usagePeriods.id} = v.id`))
    .returning(getTableColumns(usagePeriods));
  return new Map(updated.map((row) => [row.id, row]));
}

async function writeEstimated(tx: Tx, item: Work, facts: PeriodFacts, run: RollupRun, included: number | null) {
  const lastMeasured = run.offlinePolicy === "skip" ? 0 : await lastMeasuredValue(tx, item.period);
  const value = periodValues(item.period, { all: item.all, included, facts: { ...facts, lastMeasured } });
  return (await writeValues(tx, run.vendorId, new Map([[item.period.id, value]]))).get(item.period.id);
}

function dueWork(rows: Awaited<ReturnType<typeof lockedBatch>>, due: readonly DuePeriod[], run: RollupRun): Work[] {
  const byId = new Map(rows.map((row) => [row.period.id, row]));
  return due.flatMap((item) => {
    const row = byId.get(item.period.id);
    if (!row || !isLive(row.period, run.graceEnd)) {
      return [];
    }
    const all = periodDays(row.period, run.now);
    return [{ ...row, all, wanted: wantedDays(all, item.days), refresh: item.refresh }];
  });
}

async function limitsOf(tx: Tx, work: readonly Work[], run: RollupRun) {
  const wanted = new Map<string, LicenseRow>();
  for (const item of work) {
    if ((item.refresh && run.now < item.period.endsAt) || item.meter.floorFromLimit) {
      wanted.set(item.license.id, item.license);
    }
  }
  return documentLimitsOf(tx, run.vendorId, [...wanted.values()]);
}

async function factsOf(tx: Tx, work: readonly Work[], run: RollupRun) {
  const windows: Window[] = [];
  for (const item of work) {
    const window = reportWindow(item.wanted, run.staleDays);
    if (window) {
      windows.push({
        ref: item.period.id,
        licenseId: item.period.licenseId,
        key: item.meter.key,
        starts: window.from.toISOString(),
        ends: window.to.toISOString(),
      });
    }
  }
  const spans = work.flatMap((item) => {
    const first = item.all[0];
    const last = item.all.at(-1);
    return first === undefined || last === undefined
      ? []
      : [
          {
            ref: item.period.id,
            licenseId: item.period.licenseId,
            key: item.meter.key,
            starts: dayDate(first).toISOString(),
            ends: addDays(dayDate(last), 1).toISOString(),
          },
        ];
  });
  const reported = await reportedDaysOf(tx, run.vendorId, windows);
  const cutoffs = await deactivationDaysOf(tx, run.vendorId, [...new Set(windows.map((window) => window.licenseId))]);
  const withReports = await withReportsOf(tx, run.vendorId, spans);
  const offline = await withOfflineActivationOf(
    tx,
    run.vendorId,
    work
      .filter((item) => !withReports.has(item.period.id))
      .map((item) => ({
        ref: item.period.id,
        licenseId: item.period.licenseId,
        starts: item.period.startsAt.toISOString(),
        ends: item.period.endsAt.toISOString(),
      })),
  );
  const hasWindow = new Set(windows.map((window) => window.ref));
  return new Map(
    work.map((item) => {
      const id = item.period.id;
      const computed = hasWindow.has(id)
        ? dailyTotals(
            item.wanted,
            reported.get(id) ?? new Map(),
            cutoffs.get(item.period.licenseId) ?? new Map(),
            run.staleDays,
          )
        : new Map<string, number>();
      const facts: PeriodFacts = {
        computed,
        hasReports: withReports.has(id),
        hasOfflineActivation: !withReports.has(id) && offline.has(id),
        lastMeasured: 0,
      };
      return [id, facts];
    }),
  );
}

export async function recomputeBatch(deps: Deps, due: readonly DuePeriod[], run: RollupRun): Promise<DuePeriod[]> {
  return deps.db.transaction(async (tx) => {
    const rows = await lockedBatch(
      tx,
      run.vendorId,
      due.map((item) => item.period.id),
    );
    const locked = new Set(rows.map((row) => row.period.id));
    const deferred = due.filter((item) => !locked.has(item.period.id));
    const work = dueWork(rows, due, run);
    if (work.length === 0) {
      return deferred;
    }
    const limits = await limitsOf(tx, work, run);
    const facts = await factsOf(tx, work, run);
    const includedOf = (item: Work) =>
      item.refresh && run.now < item.period.endsAt ? (limits.get(item.license.id)?.[item.meter.key] ?? null) : null;
    const estimated = (item: Work) => {
      const found = facts.get(item.period.id);
      return found !== undefined && !found.hasReports && found.hasOfflineActivation;
    };
    const measured = new Map(
      work
        .filter((item) => !estimated(item))
        .map((item) => [
          item.period.id,
          periodValues(item.period, {
            all: item.all,
            included: includedOf(item),
            facts: facts.get(item.period.id) as PeriodFacts,
          }),
        ]),
    );
    const updated = await writeValues(tx, run.vendorId, measured);
    const carried = work.filter(estimated).sort((a, b) => a.period.startsAt.getTime() - b.period.startsAt.getTime());
    for (const item of carried) {
      const row = await writeEstimated(tx, item, facts.get(item.period.id) as PeriodFacts, run, includedOf(item));
      if (row) {
        updated.set(row.id, row);
      }
    }
    const cutoff = addDays(run.now, -run.staleDays).toISOString();
    const pairs = [
      ...new Map(
        work.map((item) => [
          pairKey(item.period.licenseId, item.meter.key),
          { licenseId: item.period.licenseId, key: item.meter.key },
        ]),
      ).values(),
    ];
    const stale = await staleActivationsOf(tx, run.vendorId, pairs, cutoff);
    const conflictsOf = await epochConflictsOf(tx, run.vendorId, work);
    const rules = await meterAlertRules(tx, { vendorId: run.vendorId });
    for (const item of work) {
      const period = updated.get(item.period.id) ?? item.period;
      const candidates = anomalyCandidates(period, item.meter, {
        dropPercent: run.dropPercent,
        stale: stale.get(pairKey(item.period.licenseId, item.meter.key)) ?? [],
        floor: limits.get(item.license.id)?.[item.meter.key],
        conflicts: conflictsOf(period),
      });
      const scope = { period, meter: item.meter, license: item.license, now: run.now };
      const checked = await appendAnomalies(tx, scope, candidates);
      await evaluateMeterAlerts(deps, tx, { ...scope, period: checked }, rules);
    }
    return deferred;
  });
}
