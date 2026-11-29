import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { type UsagePeriodStatus, usagePeriods, usageReports } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { addDays } from "@marquekey/platform/time";
import { and, asc, eq, sql } from "drizzle-orm";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { readSettings, readVendorSettings, vendorSetting } from "../infra/settings.ts";
import { documentLimits } from "../licenses/licenses.limits.ts";
import { ownedLicense, visibleLicenses } from "../licenses/licenses.view.ts";
import { latestUsages, overLimitOf, sumCounters } from "./usage.limits.ts";
import { lateReportsOf, viewsOf, visiblePeriod } from "./usage.view.ts";

export interface UsagePeriodRequest {
  from?: Date | undefined;
  to?: Date | undefined;
}

const DAY_MS = 86_400_000;

async function periodOf(deps: Pick<BaseDeps, "now">, tx: Tx, vendorId: string, request: UsagePeriodRequest) {
  const to = request.to ?? deps.now();
  const defaultDays = await vendorSetting(tx, vendorId, "usage.defaultPeriodDays");
  const { "usage.maxPeriodDays": maxDays } = await readSettings(tx, ["usage.maxPeriodDays"]);
  const from = request.from ?? addDays(to, -Math.min(defaultDays, maxDays));
  if (from >= to || to.getTime() - from.getTime() > maxDays * DAY_MS) {
    throw new AppError(
      "invalid_request",
      defineMessage("the period must end after it starts and fit in the longest period allowed"),
    );
  }
  return { from, to };
}

export async function maxUsageObserved(
  db: Db | Tx,
  ref: { vendorId: string; licenseId: string },
  period: { from: Date; to: Date },
): Promise<Record<string, number>> {
  const rows = await db.execute<{ key: string; observed: string }>(sql`
    select key, max(day_total)::text as observed from (
      select key, day, sum(peak) as day_total from (
        select r.activation_id, e.key, date_trunc('day', r.reported_at at time zone 'UTC') as day,
          max(e.value::numeric) as peak
        from usage_reports r, jsonb_each_text(r.usage) e
        where r.vendor_id = ${ref.vendorId}
          and r.activation_id in (select id from activations where vendor_id = ${ref.vendorId} and license_id = ${ref.licenseId})
          and r.reported_at >= ${period.from.toISOString()}::timestamptz
          and r.reported_at < ${period.to.toISOString()}::timestamptz
        group by r.activation_id, e.key, day
      ) per_activation group by key, day
    ) per_day group by key order by key`);
  return Object.fromEntries(rows.map((row) => [row.key, Number(row.observed)]));
}

export async function licenseUsage(deps: Deps, principal: Principal, id: string, request: UsagePeriodRequest) {
  return deps.db.transaction(
    async (tx) => {
      const license = await ownedLicense(tx, principal, id, undefined, "read");
      const period = await periodOf(deps, tx, license.vendorId, request);
      const rows = await tx
        .select()
        .from(activations)
        .where(and(eq(activations.vendorId, license.vendorId), eq(activations.licenseId, license.id)))
        .orderBy(asc(activations.id));
      const latest = new Map(
        (
          await latestUsages(
            tx,
            license,
            rows.map((row) => row.id),
          )
        ).map((row) => [row.activationId, row]),
      );
      const current = sumCounters(
        rows.filter((row) => row.status === "active").flatMap((row) => latest.get(row.id) ?? []),
      );
      const limits = await documentLimits(deps, tx, license);
      return {
        from: period.from.toISOString(),
        to: period.to.toISOString(),
        current,
        limits,
        overLimit: overLimitOf(limits, current),
        maxUsageObserved: await maxUsageObserved(tx, { vendorId: license.vendorId, licenseId: license.id }, period),
        activations: rows.map((activation) => ({
          activationId: activation.id,
          status: activation.status,
          reportedAt: latest.get(activation.id)?.reportedAt.toISOString() ?? null,
          source: latest.get(activation.id)?.source ?? null,
          usage: latest.get(activation.id)?.usage ?? {},
        })),
      };
    },
    { isolationLevel: "repeatable read" },
  );
}

const PERIODS_ORDER: Keyset = { sort: usagePeriods.startsAt, id: usagePeriods.id, direction: "desc" };

export async function listPeriods(
  deps: Deps,
  principal: Principal,
  request: PageRequest & {
    licenseId?: string | undefined;
    meterId?: string | undefined;
    status?: UsagePeriodStatus | undefined;
  },
) {
  const window = await pageWindow(deps.db, request, "upd_");
  const rows = await deps.db
    .select({ period: usagePeriods, meter: usageMeters })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(
        eq(usageMeters.vendorId, usagePeriods.vendorId),
        eq(usageMeters.productId, usagePeriods.productId),
        eq(usageMeters.mode, usagePeriods.mode),
        eq(usageMeters.id, usagePeriods.meterId),
      ),
    )
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, usagePeriods.vendorId),
        eq(licenses.productId, usagePeriods.productId),
        eq(licenses.mode, usagePeriods.mode),
        eq(licenses.id, usagePeriods.licenseId),
      ),
    )
    .where(
      and(
        visibleLicenses(principal, "read"),
        request.licenseId === undefined ? undefined : eq(usagePeriods.licenseId, request.licenseId),
        request.meterId === undefined ? undefined : eq(usagePeriods.meterId, request.meterId),
        request.status === undefined ? undefined : eq(usagePeriods.status, request.status),
        afterPosition(window, PERIODS_ORDER),
      ),
    )
    .orderBy(...orderOf(PERIODS_ORDER))
    .limit(window.limit + 1);
  const shown = rows.slice(0, window.limit);
  const views = await viewsOf(deps.db, shown);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.period.startsAt, id: row.period.id }),
    (row) => views[shown.indexOf(row)] as (typeof views)[number],
  );
}

export async function periodBreakdown(deps: Deps, principal: Principal, id: string) {
  const { period, meter } = await visiblePeriod(deps.db, principal, id, undefined, "read");
  const settings = await readVendorSettings(deps.db, period.vendorId, ["usage.chartActivations"]);
  const scope = sql`r.vendor_id = ${period.vendorId} and r.mode = ${period.mode}
    and r.activation_id in (
      select id from ${activations} where vendor_id = ${period.vendorId} and license_id = ${period.licenseId})
    and (r.usage ->> ${meter.key}) is not null
    and r.reported_at >= ${period.startsAt.toISOString()}::timestamptz
    and r.reported_at < ${period.endsAt.toISOString()}::timestamptz`;
  const rows = await deps.db.execute<{
    activationId: string;
    hostname: string | null;
    day: string;
    peak: string;
    total: string;
  }>(sql`
    with daily as (
      select r.activation_id, to_char(r.reported_at at time zone 'UTC', 'YYYY-MM-DD') as day,
        max((r.usage ->> ${meter.key})::numeric) as peak
      from ${usageReports} r where ${scope} group by 1, 2
    ), ranked as (
      select activation_id, max(peak) as top
      from daily group by activation_id order by top desc, activation_id limit ${settings["usage.chartActivations"]}
    )
    select d.activation_id as "activationId", a.hostname, d.day, d.peak::text as peak,
      (select count(distinct activation_id) from daily)::text as total
    from daily d
    join ranked using (activation_id)
    join ${activations} a on a.vendor_id = ${period.vendorId} and a.id = d.activation_id
    order by d.activation_id, d.day`);
  const byActivation = new Map<
    string,
    { activationId: string; hostname: string | null; daily: Record<string, number> }
  >();
  for (const row of rows) {
    const entry = byActivation.get(row.activationId) ?? {
      activationId: row.activationId,
      hostname: row.hostname,
      daily: {},
    };
    entry.daily[row.day] = Number(row.peak);
    byActivation.set(row.activationId, entry);
  }
  const shown = [...byActivation.values()].map((entry) => ({
    ...entry,
    peak: Math.max(...Object.values(entry.daily)),
  }));
  return {
    periodId: period.id,
    meterKey: meter.key,
    activations: shown.sort((a, b) => b.peak - a.peak || (a.activationId < b.activationId ? -1 : 1)),
    totalActivations: Number(rows[0]?.total ?? 0),
    lateReports: (await lateReportsOf(deps.db, period.vendorId, [period.id])).get(period.id) ?? 0,
  };
}
