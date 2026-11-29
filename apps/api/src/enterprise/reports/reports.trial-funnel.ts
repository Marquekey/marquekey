import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { trialClaims, trials } from "@marquekey/db/trials";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { type ReportScope, type ReportTable, ratio, visibleToVendor, windowOf } from "./reports.window.ts";

const claimedAt = sql`(select min(${trialClaims.claimedAt}) from ${trialClaims}
  where ${trialClaims.vendorId} = ${trials.vendorId} and ${trialClaims.productId} = ${trials.productId}
  and ${trialClaims.mode} = ${trials.mode} and ${trialClaims.trialId} = ${trials.id})`;

const firstActivationAt = sql`(select min(${activations.firstSeenAt}) from ${activations}
  where ${activations.vendorId} = ${trials.vendorId} and ${activations.productId} = ${trials.productId}
  and ${activations.mode} = ${trials.mode} and ${activations.licenseId} = ${trials.licenseId})`;

const hoursSince = (moment: ReturnType<typeof sql>) =>
  sql`extract(epoch from (${moment} - ${trials.createdAt})) / 3600.0`;

const median = (moment: ReturnType<typeof sql>) =>
  sql<number | null>`percentile_cont(0.5) within group (order by ${hoursSince(moment)})`;

const monthOfStart = sql<string>`to_char(${trials.createdAt} at time zone 'UTC', 'YYYY-MM')`;

const hours = (value: number | null) => (value === null ? "" : value.toFixed(2));

export async function trialFunnelReport(
  db: Db | Tx,
  scope: ReportScope,
  input: { months: number },
  now: Date,
): Promise<ReportTable> {
  const window = windowOf(now, input.months);
  const measures = {
    started: sql<number>`count(*)::int`,
    claimed: sql<number>`(count(*) filter (where ${claimedAt} is not null))::int`,
    activated: sql<number>`(count(*) filter (where ${firstActivationAt} is not null))::int`,
    extended: sql<number>`(count(*) filter (where ${trials.selfExtendedAt} is not null or ${trials.salesExtendedSeconds} > 0))::int`,
    converted: sql<number>`(count(*) filter (where ${trials.convertedAt} is not null))::int`,
    medianClaim: median(claimedAt),
    medianActivation: median(firstActivationAt),
    medianConversion: median(sql`${trials.convertedAt}`),
  };
  const filter = and(
    visibleToVendor(scope),
    scope.productId === null ? undefined : eq(trials.productId, scope.productId),
    gte(trials.createdAt, window.from),
    lt(trials.createdAt, window.to),
  );
  const query = (bySource: boolean) =>
    db
      .select({
        month: monthOfStart,
        source: bySource ? sql<string>`${trials.source}` : sql<string>`'all'`,
        ...measures,
      })
      .from(trials)
      .innerJoin(
        licenses,
        and(
          eq(licenses.vendorId, trials.vendorId),
          eq(licenses.productId, trials.productId),
          eq(licenses.mode, trials.mode),
          eq(licenses.id, trials.licenseId),
        ),
      )
      .where(filter)
      .groupBy(bySource ? sql`1, 2` : sql`1`);
  const found = [...(await query(true)), ...(await query(false))];
  found.sort((a, b) => a.month.localeCompare(b.month) || a.source.localeCompare(b.source));
  return {
    header: [
      "month",
      "source",
      "started",
      "claimed",
      "activated",
      "extended",
      "converted",
      "conversion_rate",
      "median_claim_hours",
      "median_first_activation_hours",
      "median_conversion_hours",
    ],
    rows: found.map((row) => [
      row.month,
      row.source,
      row.started,
      row.claimed,
      row.activated,
      row.extended,
      row.converted,
      ratio(row.converted, row.started),
      hours(row.medianClaim),
      hours(row.medianActivation),
      hours(row.medianConversion),
    ]),
  };
}
