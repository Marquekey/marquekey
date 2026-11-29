import type { Db, Tx } from "@marquekey/db";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { subscriptions } from "@marquekey/db/subscriptions";
import { and, eq, type SQL, sql } from "drizzle-orm";

export const paidLicenseCondition: SQL = sql`(
  ${licenses.status} <> 'revoked'
  and ${licenses.term} <> 'trial'
  and exists (
    select 1 from ${plans}
    where ${plans.vendorId} = ${licenses.vendorId}
      and ${plans.productId} = ${licenses.productId}
      and ${plans.mode} = ${licenses.mode}
      and ${plans.resellerScope} = ${licenses.resellerScope}
      and ${plans.id} = ${licenses.planId}
      and ${plans.sellable}
  )
  and (
    exists (
      select 1 from ${orders}
      where ${orders.vendorId} = ${licenses.vendorId}
        and ${orders.productId} = ${licenses.productId}
        and ${orders.mode} = ${licenses.mode}
        and ${orders.licenseId} = ${licenses.id}
        and ${orders.status} = 'paid'
        and ${orders.amount} > 0
    )
    or (
      ${licenses.paidThroughAt} is not null
      and exists (
        select 1 from ${subscriptions}
        where ${subscriptions.vendorId} = ${licenses.vendorId}
          and ${subscriptions.productId} = ${licenses.productId}
          and ${subscriptions.mode} = ${licenses.mode}
          and ${subscriptions.licenseId} = ${licenses.id}
          and ${subscriptions.kind} = 'license'
      )
    )
    or exists (
      select 1 from ${licenseCommercial}
      where ${licenseCommercial.vendorId} = ${licenses.vendorId}
        and ${licenseCommercial.productId} = ${licenses.productId}
        and ${licenseCommercial.mode} = ${licenses.mode}
        and ${licenseCommercial.licenseId} = ${licenses.id}
        and ${licenseCommercial.channel} = 'sales'
        and ${licenseCommercial.priceAmount} > 0
    )
  )
)`;

export async function countPaidLiveLicenses(db: Db | Tx, filter: { vendorId?: string } = {}): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(licenses)
    .where(
      and(
        eq(licenses.mode, "live"),
        filter.vendorId === undefined ? undefined : eq(licenses.vendorId, filter.vendorId),
        paidLicenseCondition,
      ),
    );
  return row?.count ?? 0;
}

export const firstPaidAtExpression: SQL<Date | null> = sql`least(
  (
    select min(coalesce(${orders.paidAt}, ${orders.createdAt})) from ${orders}
    where ${orders.vendorId} = ${licenses.vendorId}
      and ${orders.productId} = ${licenses.productId}
      and ${orders.mode} = ${licenses.mode}
      and ${orders.licenseId} = ${licenses.id}
      and ${orders.status} = 'paid'
      and ${orders.amount} > 0
  ),
  (
    select min(${subscriptions.createdAt}) from ${subscriptions}
    where ${licenses.paidThroughAt} is not null
      and ${subscriptions.vendorId} = ${licenses.vendorId}
      and ${subscriptions.productId} = ${licenses.productId}
      and ${subscriptions.mode} = ${licenses.mode}
      and ${subscriptions.licenseId} = ${licenses.id}
      and ${subscriptions.kind} = 'license'
  ),
  (
    select min(${licenseCommercial.createdAt}) from ${licenseCommercial}
    where ${licenseCommercial.vendorId} = ${licenses.vendorId}
      and ${licenseCommercial.productId} = ${licenses.productId}
      and ${licenseCommercial.mode} = ${licenses.mode}
      and ${licenseCommercial.licenseId} = ${licenses.id}
      and ${licenseCommercial.channel} = 'sales'
      and ${licenseCommercial.priceAmount} > 0
  )
)`;
