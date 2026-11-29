import type { Db, Tx } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { and, eq, gte, lt, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { monthIndex, type ReportScope, type ReportTable, ratio, visibleToVendor, windowOf } from "./reports.window.ts";

export const COHORT_GROUPS = ["none", "plan", "channel", "reseller"] as const;
export type CohortGroup = (typeof COHORT_GROUPS)[number];

const endedAt = sql`least(
  case when ${licenses.status} = 'revoked' then coalesce(
    (select max(e.at) from ${events} e where e.vendor_id = ${licenses.vendorId} and e.license_id = ${licenses.id} and e.action = 'license.revoked'),
    ${licenses.updatedAt}) end,
  ${licenses.contractEndsAt})`;

const monthOf = (column: SQLWrapper) => sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM')`;

function groupOf(group: CohortGroup): SQL<string> {
  switch (group) {
    case "plan":
      return sql<string>`${licenses.planId}`;
    case "channel":
      return sql<string>`${licenseCommercial.channel}`;
    case "reseller":
      return sql<string>`coalesce(${licenses.resellerId}, 'direct')`;
    default:
      return sql<string>`'all'`;
  }
}

export async function cohortsReport(
  db: Db | Tx,
  scope: ReportScope,
  input: { months: number; group: CohortGroup },
  now: Date,
): Promise<ReportTable> {
  const window = windowOf(now, input.months);
  const group = groupOf(input.group);
  const cohort = monthOf(licenses.createdAt);
  const ended = sql<string | null>`to_char(${endedAt} at time zone 'UTC', 'YYYY-MM')`;
  const found = await db
    .select({ cohort, group: sql<string>`${group}`, ended, count: sql<number>`count(*)::int` })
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
        visibleToVendor(scope),
        scope.productId === null ? undefined : eq(licenses.productId, scope.productId),
        gte(licenses.createdAt, window.from),
        lt(licenses.createdAt, window.to),
      ),
    )
    .groupBy(sql`1, 2, 3`);
  const cells = new Map<string, { size: number; endedAt: Map<number, number> }>();
  for (const row of found) {
    const key = `${row.cohort}\u0000${row.group}`;
    const cell = cells.get(key) ?? { size: 0, endedAt: new Map() };
    cell.size += row.count;
    if (row.ended !== null) {
      const index = monthIndex(row.ended);
      cell.endedAt.set(index, (cell.endedAt.get(index) ?? 0) + row.count);
    }
    cells.set(key, cell);
  }
  const lastIndex = monthIndex(window.labels.at(-1) ?? "");
  const rows: ReportTable["rows"] = [];
  const keys = [...cells.keys()].sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    const [label = "", name = ""] = key.split("\u0000");
    const cell = cells.get(key);
    if (!cell) {
      continue;
    }
    const first = monthIndex(label);
    for (let offset = 0; first + offset <= lastIndex; offset += 1) {
      let gone = 0;
      for (const [index, count] of cell.endedAt) {
        if (index <= first + offset) {
          gone += count;
        }
      }
      const active = cell.size - gone;
      rows.push([label, name, offset, cell.size, active, ratio(active, cell.size)]);
    }
  }
  return { header: ["cohort", "group", "month_offset", "size", "active", "retention"], rows };
}
