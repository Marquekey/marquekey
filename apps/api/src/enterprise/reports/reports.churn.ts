import type { Db, Tx } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { subscriptions } from "@marquekey/db/subscriptions";
import { and, eq, gte, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import type { ReportScope, ReportTable } from "./reports.window.ts";
import { visibleToVendor, windowOf } from "./reports.window.ts";

const monthOf = (column: SQL | ReturnType<typeof sql>) => sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM')`;

const lastEvent = (action: string) => sql`coalesce(
  (select max(e.at) from ${events} e where e.vendor_id = ${licenses.vendorId} and e.license_id = ${licenses.id} and e.action = ${action}),
  ${licenses.updatedAt})`;

export async function churnReport(
  db: Db | Tx,
  scope: ReportScope,
  input: { months: number },
  now: Date,
): Promise<ReportTable> {
  const window = windowOf(now, input.months);
  const base = and(
    visibleToVendor(scope),
    scope.productId === null ? undefined : eq(licenses.productId, scope.productId),
  );
  const licenseRows = async (reason: string, at: SQL, where: SQL | undefined) =>
    (
      await db
        .select({ month: monthOf(at), count: sql<number>`count(*)::int` })
        .from(licenses)
        .where(
          and(
            base,
            where,
            sql`${at} >= ${window.from.toISOString()}::timestamptz`,
            sql`${at} < ${window.to.toISOString()}::timestamptz`,
          ),
        )
        .groupBy(sql`1`)
    ).map((row) => ({ ...row, entity: "license", reason }));
  const revokedAt = lastEvent("license.revoked");
  const suspendedAt = lastEvent("license.suspended");
  const revoked = await licenseRows("revoked", revokedAt, eq(licenses.status, "revoked"));
  const dunning = await licenseRows(
    "dunning",
    suspendedAt,
    and(eq(licenses.status, "suspended"), eq(licenses.suspensionReason, "dunning")),
  );
  const ended = await db
    .select({ month: monthOf(sql`${licenses.contractEndsAt}`), count: sql<number>`count(*)::int` })
    .from(licenses)
    .where(
      and(
        base,
        inArray(licenses.term, ["fixed", "subscription"]),
        sql`${licenses.status} <> 'revoked' and coalesce(${licenses.suspensionReason}, '') <> 'dunning'`,
        gte(licenses.contractEndsAt, window.from),
        lt(licenses.contractEndsAt, window.to),
        lte(licenses.contractEndsAt, now),
      ),
    )
    .groupBy(sql`1`);
  const subscriptionRows = await db
    .select({
      month: monthOf(sql`${subscriptions.updatedAt}`),
      status: subscriptions.status,
      count: sql<number>`count(*)::int`,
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
    .where(
      and(
        base,
        inArray(subscriptions.kind, ["license", "support"]),
        inArray(subscriptions.status, ["canceled", "unpaid"]),
        gte(subscriptions.updatedAt, window.from),
        lt(subscriptions.updatedAt, window.to),
      ),
    )
    .groupBy(sql`1, 2`);
  const all = [
    ...revoked,
    ...dunning,
    ...ended.map((row) => ({ ...row, entity: "license", reason: "contract_ended" })),
    ...subscriptionRows.map((row) => ({
      month: row.month,
      count: row.count,
      entity: "subscription",
      reason: row.status === "canceled" ? "canceled" : "dunning",
    })),
  ];
  all.sort(
    (a, b) => a.month.localeCompare(b.month) || a.entity.localeCompare(b.entity) || a.reason.localeCompare(b.reason),
  );
  return {
    header: ["month", "entity", "reason", "count"],
    rows: all.map((row) => [row.month, row.entity, row.reason, row.count]),
  };
}
