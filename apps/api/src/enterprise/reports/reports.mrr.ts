import type { Db, Tx } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { and, asc, desc, eq, gte, inArray, lt, not, sql } from "drizzle-orm";
import { annualAmountOf } from "../../license-commercial/license-commercial.annual.ts";
import {
  type Cell,
  monthIndex,
  monthStart,
  type ReportScope,
  type ReportTable,
  visibleToVendor,
  windowOf,
} from "./reports.window.ts";

const TOGGLES = ["license.suspended", "license.resumed", "license.expired", "license.renewed"];
const LIFECYCLE = [...TOGGLES, "license.revoked"];

type Movement = "new" | "expansion" | "contraction" | "churn" | "reactivation";

interface Timeline {
  createdAt: number;
  annual: number;
  currency: string;
  steps: { at: number; action: string; delta: number }[];
}

function activeAt(timeline: Timeline, at: number): boolean {
  if (timeline.createdAt >= at) {
    return false;
  }
  let suspended = false;
  let expired = false;
  for (const step of timeline.steps) {
    if (step.at >= at) {
      break;
    }
    if (step.action === "license.revoked") {
      return false;
    }
    if (step.action === "license.suspended") {
      suspended = true;
    } else if (step.action === "license.resumed") {
      suspended = false;
    } else if (step.action === "license.expired") {
      expired = true;
    } else if (step.action === "license.renewed") {
      expired = false;
    }
  }
  return !suspended && !expired;
}

function annualAt(timeline: Timeline, at: number): number {
  const later = timeline.steps.filter((step) => step.at >= at).reduce((sum, step) => sum + step.delta, 0);
  return timeline.annual - later;
}

function changeIn(timeline: Timeline, from: number, to: number): number {
  return timeline.steps.filter((step) => step.at >= from && step.at < to).reduce((sum, step) => sum + step.delta, 0);
}

function revokedBefore(scope: ReportScope, at: Date) {
  return sql`exists (select 1 from ${events} where ${events.vendorId} = ${scope.vendorId} and ${events.mode} = ${scope.mode} and ${events.licenseId} = ${licenses.id} and ${events.action} = 'license.revoked' and ${events.at} < ${at.toISOString()}::timestamptz)`;
}

async function loadTimelines(
  db: Db | Tx,
  scope: ReportScope,
  window: { from: Date; to: Date },
): Promise<Map<string, Timeline>> {
  const found = await db
    .select({
      id: licenses.id,
      createdAt: licenses.createdAt,
      term: licenses.term,
      currency: licenseCommercial.currency,
      interval: licenseCommercial.interval,
      priceAmount: licenseCommercial.priceAmount,
      supportAmount: licenseCommercial.supportAmount,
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
        visibleToVendor(scope),
        scope.productId === null ? undefined : eq(licenses.productId, scope.productId),
        sql`${licenses.term} <> 'trial' and ${licenseCommercial.channel} <> 'trial'`,
        lt(licenses.createdAt, window.to),
        not(revokedBefore(scope, window.from)),
      ),
    );
  const timelines = new Map<string, Timeline>();
  for (const row of found) {
    timelines.set(row.id, {
      createdAt: row.createdAt.getTime(),
      annual: annualAmountOf(row),
      currency: row.currency,
      steps: [],
    });
  }
  if (timelines.size === 0) {
    return timelines;
  }
  const ofVendor = and(
    eq(events.vendorId, scope.vendorId),
    eq(events.mode, scope.mode),
    sql`${events.licenseId} in (select ${licenses.id} from ${licenses} where ${visibleToVendor(scope)})`,
  );
  const pair = sql`${events.action} in ('license.suspended', 'license.resumed')`;
  const before = await db
    .selectDistinctOn([events.licenseId, pair], { licenseId: events.licenseId, at: events.at, action: events.action })
    .from(events)
    .where(and(ofVendor, inArray(events.action, TOGGLES), lt(events.at, window.from)))
    .orderBy(events.licenseId, pair, desc(events.at), desc(events.id));
  const happened = await db
    .select({ licenseId: events.licenseId, at: events.at, action: events.action, data: events.data })
    .from(events)
    .where(
      and(
        ofVendor,
        inArray(events.action, [...LIFECYCLE, "license.updated"]),
        sql`(${events.action} <> 'license.updated' or ${events.data} -> 'annualAmount' is not null)`,
        gte(events.at, window.from),
      ),
    )
    .orderBy(asc(events.at), asc(events.id));
  const earlier = [...before].sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const event of [...earlier.map((row) => ({ ...row, data: {} })), ...happened]) {
    const timeline = event.licenseId === null ? undefined : timelines.get(event.licenseId);
    if (timeline) {
      const amount = (event.data as Record<string, unknown>).annualAmount as { from?: number; to?: number } | undefined;
      const delta = event.action === "license.updated" ? (amount?.to ?? 0) - (amount?.from ?? 0) : 0;
      timeline.steps.push({ at: event.at.getTime(), action: event.action, delta });
    }
  }
  return timelines;
}

function movementOf(timeline: Timeline, start: number, end: number): { movement: Movement; annual: number } | null {
  const wasActive = activeAt(timeline, start);
  const isActive = activeAt(timeline, end);
  if (!wasActive && isActive) {
    const movement = timeline.createdAt >= start ? "new" : "reactivation";
    return { movement, annual: annualAt(timeline, end) };
  }
  if (wasActive && !isActive) {
    return { movement: "churn", annual: annualAt(timeline, start) };
  }
  if (wasActive && isActive) {
    const change = changeIn(timeline, start, end);
    return { movement: change > 0 ? "expansion" : "contraction", annual: Math.abs(change) };
  }
  return null;
}

export async function mrrMovementsReport(
  db: Db | Tx,
  scope: ReportScope,
  input: { months: number },
  now: Date,
): Promise<ReportTable> {
  const window = windowOf(now, input.months);
  const timelines = await loadTimelines(db, scope, window);
  const totals = new Map<string, Record<Movement, number>>();
  for (const label of window.labels) {
    const start = monthStart(monthIndex(label)).getTime();
    const end = monthStart(monthIndex(label) + 1).getTime();
    for (const timeline of timelines.values()) {
      const moved = movementOf(timeline, start, end);
      if (moved && moved.annual !== 0) {
        const key = `${label}\u0000${timeline.currency}`;
        const entry = totals.get(key) ?? { new: 0, expansion: 0, contraction: 0, churn: 0, reactivation: 0 };
        entry[moved.movement] += moved.annual;
        totals.set(key, entry);
      }
    }
  }
  const rows: Cell[][] = [];
  for (const key of [...totals.keys()].sort((a, b) => a.localeCompare(b))) {
    const [label = "", currency = ""] = key.split("\u0000");
    const entry = totals.get(key);
    if (entry) {
      const monthly = (movement: Movement) => Math.round(entry[movement] / 12);
      const net =
        monthly("new") + monthly("expansion") + monthly("reactivation") - monthly("contraction") - monthly("churn");
      rows.push([
        label,
        currency,
        monthly("new"),
        monthly("expansion"),
        monthly("contraction"),
        monthly("churn"),
        monthly("reactivation"),
        net,
      ]);
    }
  }
  return { header: ["month", "currency", "new", "expansion", "contraction", "churn", "reactivation", "net"], rows };
}
