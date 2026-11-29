import { activations } from "@marquekey/db/activations";
import { type LicenseChannel, licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { ownedProduct } from "../infra/products.ts";
import type { Reach } from "../infra/scope.ts";
import { type LicenseScope, visibleLicenses } from "../licenses/licenses.view.ts";
import { paidLicenseCondition } from "./reports.paid.ts";
import { type Period, periodOf } from "./reports.period.ts";

export interface ReportFilter {
  productId?: string | undefined;
  channel?: LicenseChannel | undefined;
  period?: string | undefined;
}

async function filterOf(
  deps: Pick<BaseDeps, "db">,
  principal: LicenseScope,
  productId: string | undefined,
  reach: Reach,
) {
  if (productId !== undefined) {
    await ownedProduct(deps.db, principal, productId);
  }
  return and(
    visibleLicenses(principal, reach),
    productId === undefined ? undefined : eq(licenses.productId, productId),
  );
}

export async function emissionReport(deps: BaseDeps, principal: LicenseScope, filter: ReportFilter, reach: Reach) {
  const period: Period = periodOf(deps.now(), filter.period);
  const scope = await filterOf(deps, principal, filter.productId, reach);
  const channelScope = filter.channel === undefined ? undefined : eq(licenseCommercial.channel, filter.channel);
  const createdInPeriod = and(gte(licenses.createdAt, period.from), lt(licenses.createdAt, period.to));
  const licenseQuery = deps.db
    .select({
      productId: licenses.productId,
      planId: licenses.planId,
      planName: plans.name,
      channel: licenseCommercial.channel,
      active: sql<number>`(count(*) filter (where ${licenses.status} = 'active'))::int`,
      suspended: sql<number>`(count(*) filter (where ${licenses.status} = 'suspended'))::int`,
      created: sql<number>`(count(*) filter (where ${createdInPeriod}))::int`,
      paid: sql<number>`(count(*) filter (where ${paidLicenseCondition} and ${licenses.status} in ('active', 'suspended')))::int`,
    })
    .from(licenses)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, licenses.vendorId),
        eq(plans.productId, licenses.productId),
        eq(plans.mode, licenses.mode),
        eq(plans.resellerScope, licenses.resellerScope),
        eq(plans.id, licenses.planId),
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
    .where(and(scope, channelScope))
    .groupBy(licenses.productId, licenses.planId, plans.name, licenseCommercial.channel)
    .orderBy(licenses.productId, plans.name, licenseCommercial.channel);
  const activationsOfLicenses = deps.db
    .select({
      productId: activations.productId,
      count: sql<number>`count(*)::int`,
    })
    .from(activations)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activations.vendorId),
        eq(licenses.productId, activations.productId),
        eq(licenses.mode, activations.mode),
        eq(licenses.id, activations.licenseId),
      ),
    )
    .$dynamic();
  const activationQuery = (
    filter.channel === undefined
      ? activationsOfLicenses
      : activationsOfLicenses.innerJoin(
          licenseCommercial,
          and(
            eq(licenseCommercial.vendorId, licenses.vendorId),
            eq(licenseCommercial.productId, licenses.productId),
            eq(licenseCommercial.mode, licenses.mode),
            eq(licenseCommercial.licenseId, licenses.id),
          ),
        )
  )
    .where(and(scope, channelScope, eq(activations.status, "active")))
    .groupBy(activations.productId);
  const [licenseRows, activationRows, usage] = await Promise.all([
    licenseQuery,
    activationQuery,
    maxUsage(deps, principal, period, { productId: filter.productId, channel: filter.channel, reach }),
  ]);
  const totals = { active: 0, suspended: 0, created: 0, paid: 0, activations: 0 };
  for (const row of licenseRows) {
    totals.active += row.active;
    totals.suspended += row.suspended;
    totals.created += row.created;
    totals.paid += row.paid;
  }
  for (const row of activationRows) {
    totals.activations += row.count;
  }
  return {
    period: period.label,
    mode: principal.mode,
    generatedAt: deps.now().toISOString(),
    totals,
    byPlan: licenseRows,
    activations: activationRows,
    maxUsageObserved: usage,
  };
}

function peakReseller(principal: LicenseScope, reach: Reach) {
  if (principal.resellerId !== null) {
    return sql`p.reseller_id = ${principal.resellerId}`;
  }
  if (reach === "write") {
    return sql`p.reseller_id is null`;
  }
  return sql`(p.reseller_id is null or p.reseller_id in (select r.id from resellers r where r.vendor_id = ${principal.vendorId} and r.vendor_access = 'full'))`;
}

async function maxUsage(
  deps: Pick<BaseDeps, "db">,
  principal: LicenseScope,
  period: Period,
  { productId, channel, reach }: { productId: string | undefined; channel: LicenseChannel | undefined; reach: Reach },
) {
  const productIds = productId === undefined ? principal.productIds : [productId];
  const products = productIds
    ? sql`and p.product_id in (${sql.join(
        productIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql``;
  const reseller = peakReseller(principal, reach);
  const channelFilter =
    channel === undefined
      ? sql``
      : sql`and exists (
          select 1 from activations a
          join license_commercial c on c.vendor_id = a.vendor_id and c.product_id = a.product_id
            and c.mode = a.mode and c.license_id = a.license_id
          where a.vendor_id = p.vendor_id and a.product_id = p.product_id and a.mode = p.mode
            and a.id = p.activation_id and c.channel = ${channel})`;
  const rows = await deps.db.execute<{ product_id: string; key: string; observed: string }>(sql`
    select product_id, key, max(day_total)::text as observed from (
      select p.product_id, p.key, p.day, sum(p.peak) as day_total
      from usage_daily_peaks p
      where p.vendor_id = ${principal.vendorId}
        and p.mode = ${principal.mode}
        and ${reseller}
        ${products}
        ${channelFilter}
        and p.day >= ${period.from.toISOString()}::timestamptz
        and p.day < ${period.to.toISOString()}::timestamptz
      group by p.product_id, p.key, p.day
    ) per_day group by product_id, key order by product_id, key`);
  return rows.map((row) => ({ productId: row.product_id, limit: row.key, maxObserved: Number(row.observed) }));
}
