import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { TRIAL_SOURCES, type TrialSource, trialClaims, trials } from "@marquekey/db/trials";
import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { ownedProduct } from "../infra/products.ts";
import type { Reach } from "../infra/scope.ts";
import { type LicenseScope, visibleLicenses } from "../licenses/licenses.view.ts";
import { periodOf } from "./reports.period.ts";

export interface TrialsFilter {
  productId?: string | undefined;
  period?: string | undefined;
}

interface Row {
  productId: string;
  source: TrialSource;
  started: number;
  claimed: number;
  extended: number;
  converted: number;
  cohortConverted: number;
  expired: number;
  active: number;
}

const within = (column: Parameters<typeof gte>[0], from: Date, to: Date) => and(gte(column, from), lt(column, to));

export async function trialsReport(deps: BaseDeps, principal: LicenseScope, filter: TrialsFilter, reach: Reach) {
  const now = deps.now();
  const period = periodOf(now, filter.period);
  if (filter.productId !== undefined) {
    await ownedProduct(deps.db, principal, filter.productId);
  }
  const scope = and(
    visibleLicenses(principal, reach),
    filter.productId === undefined ? undefined : eq(licenses.productId, filter.productId),
  );
  const licenseJoin = and(
    eq(licenses.vendorId, trials.vendorId),
    eq(licenses.productId, trials.productId),
    eq(licenses.mode, trials.mode),
    eq(licenses.id, trials.licenseId),
  );
  const base = await deps.db
    .select({
      productId: trials.productId,
      source: trials.source,
      started: sql<number>`(count(*) filter (where ${within(trials.createdAt, period.from, period.to)}))::int`,
      converted: sql<number>`(count(*) filter (where ${within(trials.convertedAt, period.from, period.to)}))::int`,
      cohortConverted: sql<number>`(count(*) filter (where ${within(trials.createdAt, period.from, period.to)} and ${trials.convertedAt} is not null))::int`,
      expired: sql<number>`(count(*) filter (where ${and(within(trials.endedAt, period.from, period.to), isNull(trials.convertedAt))}))::int`,
      active: sql<number>`(count(*) filter (where ${trials.convertedAt} is null and ${trials.endedAt} is null and ${trials.endsAt} > ${now.toISOString()}::timestamptz and ${licenses.status} <> 'revoked'))::int`,
    })
    .from(trials)
    .innerJoin(licenses, licenseJoin)
    .where(scope)
    .groupBy(trials.productId, trials.source);
  const claimed = await deps.db
    .select({
      productId: trials.productId,
      source: trials.source,
      count: sql<number>`count(*)::int`,
    })
    .from(trialClaims)
    .innerJoin(
      trials,
      and(
        eq(trials.vendorId, trialClaims.vendorId),
        eq(trials.productId, trialClaims.productId),
        eq(trials.mode, trialClaims.mode),
        eq(trials.id, trialClaims.trialId),
      ),
    )
    .innerJoin(licenses, licenseJoin)
    .where(and(scope, within(trialClaims.claimedAt, period.from, period.to)))
    .groupBy(trials.productId, trials.source);
  const extended = await deps.db
    .select({
      productId: trials.productId,
      source: trials.source,
      count: sql<number>`count(*)::int`,
    })
    .from(events)
    .innerJoin(
      trials,
      and(
        eq(trials.vendorId, events.vendorId),
        eq(trials.productId, events.productId),
        eq(trials.mode, events.mode),
        eq(trials.licenseId, events.licenseId),
      ),
    )
    .innerJoin(licenses, licenseJoin)
    .where(and(scope, eq(events.action, "trial.extended"), within(events.at, period.from, period.to)))
    .groupBy(trials.productId, trials.source);
  const byKey = new Map<string, Row>();
  const rowOf = (productId: string, source: TrialSource) => {
    const key = `${productId}:${source}`;
    const row = byKey.get(key) ?? {
      productId,
      source,
      started: 0,
      claimed: 0,
      extended: 0,
      converted: 0,
      cohortConverted: 0,
      expired: 0,
      active: 0,
    };
    byKey.set(key, row);
    return row;
  };
  for (const row of base) {
    Object.assign(rowOf(row.productId, row.source), row);
  }
  for (const row of claimed) {
    rowOf(row.productId, row.source).claimed = row.count;
  }
  for (const row of extended) {
    rowOf(row.productId, row.source).extended = row.count;
  }
  const rows = [...byKey.values()]
    .filter((row) => TRIAL_SOURCES.includes(row.source))
    .sort((a, b) => a.productId.localeCompare(b.productId) || a.source.localeCompare(b.source))
    .map(({ cohortConverted, ...row }) => ({
      ...row,
      cohortConverted,
      conversionRate: rateOf(cohortConverted, row.started),
    }));
  const totals = rows.reduce(
    (sum, row) => ({
      started: sum.started + row.started,
      claimed: sum.claimed + row.claimed,
      extended: sum.extended + row.extended,
      converted: sum.converted + row.converted,
      cohortConverted: sum.cohortConverted + row.cohortConverted,
      expired: sum.expired + row.expired,
      active: sum.active + row.active,
    }),
    { started: 0, claimed: 0, extended: 0, converted: 0, cohortConverted: 0, expired: 0, active: 0 },
  );
  return {
    period: period.label,
    mode: principal.mode,
    generatedAt: now.toISOString(),
    totals: { ...totals, conversionRate: rateOf(totals.cohortConverted, totals.started) },
    rows,
  };
}

function rateOf(converted: number, started: number): number | null {
  return started === 0 ? null : converted / started;
}
