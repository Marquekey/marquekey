import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import type { Interval } from "@marquekey/db/store-settings";
import { type SubscriptionStatus, subscriptions } from "@marquekey/db/subscriptions";
import { and, eq, gte, inArray, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { ownedProduct } from "../infra/products.ts";
import type { Reach } from "../infra/scope.ts";
import { visibleLicenses } from "../licenses/licenses.view.ts";
import type { ReportFilter } from "./reports.emission.ts";
import { paidLicenseCondition } from "./reports.paid.ts";
import { periodOf } from "./reports.period.ts";

const PERIODS_PER_YEAR: Record<Interval, number> = { P1M: 12, P3M: 4, P6M: 2, P1Y: 1 };
const LIVE_SUBSCRIPTION_STATUSES = ["active", "past_due", "trialing"] as const;

const periodsPerYear = sql`case ${licenseCommercial.interval} ${sql.join(
  Object.entries(PERIODS_PER_YEAR).map(([interval, count]) => sql`when ${interval} then ${count}`),
  sql` `,
)} else 0 end`;

const amountPerPeriod = sql`(case when ${licenses.term} = 'subscription' then coalesce(${licenseCommercial.priceAmount}, 0) else 0 end + ${licenseCommercial.supportAmount})`;

const isPerpetualSupport = sql`(${licenses.term} = 'perpetual' and ${licenseCommercial.interval} is null and ${licenseCommercial.supportAmount} > 0)`;

const annualAmount = sql`case when ${isPerpetualSupport} then ${licenseCommercial.supportAmount} else ${amountPerPeriod} * ${periodsPerYear} end`;

const recurringKind = sql`case when ${licenses.term} = 'perpetual' then 'support' else 'license' end`;

function subscriptionOf(licenseTable: typeof licenses, statuses: readonly string[]): SQL {
  return sql`exists (
    select 1 from ${subscriptions}
    where ${subscriptions.vendorId} = ${licenseTable.vendorId}
      and ${subscriptions.productId} = ${licenseTable.productId}
      and ${subscriptions.mode} = ${licenseTable.mode}
      and ${subscriptions.licenseId} = ${licenseTable.id}
      and ${subscriptions.kind} = ${recurringKind}
      and ${inArray(subscriptions.status, [...statuses] as SubscriptionStatus[])}
  )`;
}

export async function revenueReport(deps: BaseDeps, principal: Principal, filter: ReportFilter, reach: Reach) {
  if (filter.productId !== undefined) {
    await ownedProduct(deps.db, principal, filter.productId);
  }
  const now = deps.now();
  const scope = and(
    visibleLicenses(principal, reach),
    filter.productId === undefined ? undefined : eq(licenses.productId, filter.productId),
    filter.channel === undefined ? undefined : eq(licenseCommercial.channel, filter.channel),
  );
  const rows = await deps.db
    .select({
      productId: licenses.productId,
      channel: licenseCommercial.channel,
      currency: licenseCommercial.currency,
      licenses: sql<number>`count(*)::int`,
      arr: sql<number>`coalesce(sum(${annualAmount}), 0)::bigint`.mapWith(Number),
    })
    .from(licenses)
    .innerJoin(
      licenseCommercial,
      and(
        eq(licenseCommercial.vendorId, licenses.vendorId),
        eq(licenseCommercial.productId, licenses.productId),
        eq(licenseCommercial.mode, licenses.mode),
        eq(licenseCommercial.licenseId, licenses.id),
      ),
    )
    .where(
      and(
        scope,
        eq(licenses.status, "active"),
        or(sql`${licenseCommercial.interval} is not null`, isPerpetualSupport),
        sql`${amountPerPeriod} > 0`,
        paidLicenseCondition,
        or(ne(licenseCommercial.channel, "store"), subscriptionOf(licenses, LIVE_SUBSCRIPTION_STATUSES)),
      ),
    )
    .groupBy(licenses.productId, licenseCommercial.channel, licenseCommercial.currency)
    .orderBy(licenses.productId, licenseCommercial.channel, licenseCommercial.currency);
  const monthStart = periodOf(now, undefined);
  const [counts] = await deps.db
    .select({
      failedPayments: sql<number>`(count(*) filter (where ${subscriptions.status} in ('past_due', 'unpaid')))::int`,
      renewals: sql<number>`(count(*) filter (where ${subscriptions.status} = 'active' and ${subscriptions.cancelAtPeriodEnd} = false and ${and(gte(subscriptions.currentPeriodEnd, monthStart.from), lt(subscriptions.currentPeriodEnd, monthStart.to))}))::int`,
    })
    .from(subscriptions)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, subscriptions.vendorId),
        eq(licenses.productId, subscriptions.productId),
        eq(licenses.mode, subscriptions.mode),
        eq(licenses.id, subscriptions.licenseId),
      ),
    )
    .innerJoin(
      licenseCommercial,
      and(
        eq(licenseCommercial.vendorId, licenses.vendorId),
        eq(licenseCommercial.productId, licenses.productId),
        eq(licenseCommercial.mode, licenses.mode),
        eq(licenseCommercial.licenseId, licenses.id),
      ),
    )
    .where(and(scope, eq(subscriptions.kind, "license")));
  const totals = new Map<string, { currency: string; licenses: number; arr: number }>();
  for (const row of rows) {
    const total = totals.get(row.currency) ?? { currency: row.currency, licenses: 0, arr: 0 };
    total.licenses += row.licenses;
    total.arr += row.arr;
    totals.set(row.currency, total);
  }
  return {
    mode: principal.mode,
    generatedAt: now.toISOString(),
    estimate: true as const,
    totals: [...totals.values()].map((total) => ({ ...total, mrr: Math.round(total.arr / 12) })),
    rows: rows.map((row) => ({ ...row, mrr: Math.round(row.arr / 12) })),
    failedPayments: counts?.failedPayments ?? 0,
    renewalsThisMonth: counts?.renewals ?? 0,
  };
}
