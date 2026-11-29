import type { Tx } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { subscriptions } from "@marquekey/db/subscriptions";
import { type UsageAnomaly, usageInvoiceItems, usagePeriods } from "@marquekey/db/usage";
import { addDays } from "@marquekey/platform/time";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { customerName } from "../customers/customers.service.ts";
import type { Deps } from "../infra/context.ts";
import { readVendorSettings } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { documentLimits } from "../licenses/licenses.limits.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import type { MeterRow, PeriodRow } from "./usage.rollup.ts";

export const ANOMALY_KINDS = ["drop_then_rise", "counter_stale", "below_floor", "epoch_conflict"] as const;
export type AnomalyKind = (typeof ANOMALY_KINDS)[number];

const SYSTEM = { type: "system" } as const;

export interface Candidate {
  kind: AnomalyKind;
  ref: string;
  detail: Record<string, string | number>;
}

export function dropThenRise(daily: Record<string, number>, dropPercent: number): Candidate[] {
  const days = Object.entries(daily).sort(([a], [b]) => (a < b ? -1 : 1));
  const found: Candidate[] = [];
  for (let at = 1; at < days.length; at += 1) {
    const [day, value] = days[at] as [string, number];
    const before = (days[at - 1] as [string, number])[1];
    const isDrop = before > 0 && value * 100 <= before * (100 - dropPercent);
    const rises = days.slice(at + 1).some(([, later]) => later > value);
    if (isDrop && rises) {
      found.push({ kind: "drop_then_rise", ref: day, detail: { day, from: before, to: value } });
    }
  }
  return found;
}

async function staleActivations(tx: Tx, license: LicenseRow, key: string, now: Date, staleDays: number) {
  const cutoff = addDays(now, -staleDays).toISOString();
  const rows = await tx.execute<{ id: string }>(sql`
    select a.id from activations a
    where a.vendor_id = ${license.vendorId} and a.license_id = ${license.id} and a.status = 'active'
      and a.last_signature_at >= ${cutoff}::timestamptz
      and exists (
        select 1 from usage_reports r
        where r.vendor_id = a.vendor_id and r.activation_id = a.id and (r.usage ->> ${key}) is not null)
      and not exists (
        select 1 from usage_reports r
        where r.vendor_id = a.vendor_id and r.activation_id = a.id and (r.usage ->> ${key}) is not null
          and r.reported_at >= ${cutoff}::timestamptz)
    order by a.id`);
  return rows.map((row) => row.id);
}

async function epochConflicts(tx: Tx, period: PeriodRow) {
  const rows = await tx
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.vendorId, period.vendorId),
        eq(events.licenseId, period.licenseId),
        eq(events.action, "activation.epoch_conflict"),
        gte(events.at, period.startsAt),
        lt(events.at, period.endsAt),
      ),
    );
  return rows.map((row) => epochConflictOf(row.data));
}

export interface EpochConflict {
  activationId: string;
  epoch: number;
}

export const epochConflictOf = (data: Record<string, unknown>): EpochConflict => ({
  activationId: String(data.activationId ?? ""),
  epoch: Number(data.epoch ?? 0),
});

export interface AnomalyFacts {
  dropPercent: number;
  stale: readonly string[];
  floor: number | undefined;
  conflicts: readonly EpochConflict[];
}

export const needsFloor = (period: PeriodRow, meter: MeterRow) => meter.floorFromLimit && !period.estimated;

export function anomalyCandidates(period: PeriodRow, meter: MeterRow, facts: AnomalyFacts): Candidate[] {
  const found: Candidate[] = [];
  if (!period.estimated) {
    found.push(...dropThenRise(period.daily, facts.dropPercent));
  }
  for (const activationId of facts.stale) {
    found.push({ kind: "counter_stale", ref: activationId, detail: { activationId } });
  }
  if (needsFloor(period, meter)) {
    const floor = facts.floor;
    const last = Object.entries(period.daily)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .at(-1);
    if (floor !== undefined && last !== undefined && last[1] < floor) {
      found.push({ kind: "below_floor", ref: "floor", detail: { day: last[0], value: last[1], floor } });
    }
  }
  for (const { activationId, epoch } of facts.conflicts) {
    found.push({ kind: "epoch_conflict", ref: `${activationId}:${epoch}`, detail: { activationId, epoch } });
  }
  return found;
}

export async function appendAnomalies(
  tx: Tx,
  input: { period: PeriodRow; license: LicenseRow; now: Date },
  candidates: readonly Candidate[],
): Promise<PeriodRow> {
  const { period, license, now } = input;
  const known = new Set(period.anomalies.map((anomaly) => `${anomaly.kind}:${anomaly.detail?.ref ?? ""}`));
  const fresh = candidates.filter((candidate) => !known.has(`${candidate.kind}:${candidate.ref}`));
  if (fresh.length === 0) {
    return period;
  }
  const added: UsageAnomaly[] = fresh.map((candidate) => ({
    kind: candidate.kind,
    at: now.toISOString(),
    detail: { ref: candidate.ref, ...candidate.detail },
  }));
  const [updated] = await tx
    .update(usagePeriods)
    .set({ anomalies: [...period.anomalies, ...added] })
    .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
    .returning();
  for (const anomaly of added) {
    await recordEvent(tx, SYSTEM, {
      action: "usage.anomaly",
      ...licenseEventBase(license, now),
      data: { periodId: period.id, meterId: period.meterId, kind: anomaly.kind, ...anomaly.detail },
    });
  }
  return updated ?? period;
}

export async function recordAnomalies(
  deps: Deps,
  tx: Tx,
  input: { period: PeriodRow; meter: MeterRow; license: LicenseRow; now: Date },
): Promise<PeriodRow> {
  const { period, meter, license, now } = input;
  const settings = await readVendorSettings(tx, period.vendorId, [
    "metering.anomalyDropPercent",
    "metering.staleAfterDays",
  ]);
  const stale = await staleActivations(tx, license, meter.key, now, settings["metering.staleAfterDays"]);
  const floor = needsFloor(period, meter) ? (await documentLimits(deps, tx, license))[meter.key] : undefined;
  const conflicts = await epochConflicts(tx, period);
  const candidates = anomalyCandidates(period, meter, {
    dropPercent: settings["metering.anomalyDropPercent"],
    stale,
    floor,
    conflicts,
  });
  return appendAnomalies(tx, input, candidates);
}

export async function recordMissingMeterItems(
  tx: Tx,
  subscription: { vendorId: string; licenseId: string },
  before: Record<string, string>,
  after: Record<string, string>,
  now: Date,
) {
  const lost = Object.entries(before).filter(([meterId]) => after[meterId] === undefined);
  if (lost.length === 0) {
    return;
  }
  const [license] = await tx
    .select()
    .from(licenses)
    .where(and(eq(licenses.vendorId, subscription.vendorId), eq(licenses.id, subscription.licenseId)));
  if (!license) {
    return;
  }
  for (const [meterId, itemId] of lost) {
    const [found] = await tx
      .select({ period: usagePeriods })
      .from(usagePeriods)
      .innerJoin(
        usageMeters,
        and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
      )
      .where(
        and(
          eq(usagePeriods.vendorId, subscription.vendorId),
          eq(usagePeriods.licenseId, subscription.licenseId),
          eq(usagePeriods.meterId, meterId),
          eq(usagePeriods.status, "open"),
          eq(usageMeters.status, "active"),
        ),
      )
      .for("update", { of: usagePeriods });
    if (!found) {
      continue;
    }
    const anomaly: UsageAnomaly = {
      kind: "meter_item_missing",
      at: now.toISOString(),
      detail: { ref: itemId, itemId },
    };
    await tx
      .update(usagePeriods)
      .set({ anomalies: [...found.period.anomalies, anomaly] })
      .where(and(eq(usagePeriods.vendorId, subscription.vendorId), eq(usagePeriods.id, found.period.id)));
    await recordEvent(tx, SYSTEM, {
      action: "usage.anomaly",
      ...licenseEventBase(license, now),
      data: { periodId: found.period.id, meterId, kind: anomaly.kind, ...anomaly.detail },
    });
  }
}

export type UsageInvoiceProblem = "payment_failed" | "refunded" | "disputed";

async function isInvoiceOfPeriod(
  tx: Tx,
  connection: { vendorId: string; id: string },
  input: { period: PeriodRow; invoiceId: string },
): Promise<boolean> {
  const items = await tx
    .select({ connectionId: usageInvoiceItems.stripeConnectionId, invoiceId: usageInvoiceItems.stripeInvoiceId })
    .from(usageInvoiceItems)
    .where(
      and(eq(usageInvoiceItems.vendorId, connection.vendorId), eq(usageInvoiceItems.usagePeriodId, input.period.id)),
    );
  return (
    (items.length === 0 && input.period.status === "billing") ||
    items.some((item) => item.connectionId === connection.id && item.invoiceId === input.invoiceId)
  );
}

export async function recordUsageInvoiceProblem(
  tx: Tx,
  connection: { vendorId: string; id: string; mode: string },
  input: { periodId: string; invoiceId: string; problem: UsageInvoiceProblem; ref: string; now: Date },
): Promise<boolean> {
  const { periodId, invoiceId, problem, ref, now } = input;
  const { vendorId } = connection;
  const [found] = await tx
    .select({ period: usagePeriods, license: licenses })
    .from(usagePeriods)
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.vendorId, usagePeriods.vendorId), eq(subscriptions.id, usagePeriods.subscriptionId)),
    )
    .where(
      and(
        eq(usagePeriods.vendorId, vendorId),
        eq(usagePeriods.id, periodId),
        eq(usagePeriods.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
      ),
    )
    .for("update", { of: usagePeriods });
  if (!found || !(await isInvoiceOfPeriod(tx, connection, { period: found.period, invoiceId }))) {
    return false;
  }
  const { period, license } = found;
  const kind = `invoice_${problem}`;
  if (period.anomalies.some((anomaly) => anomaly.kind === kind && anomaly.detail?.ref === ref)) {
    return true;
  }
  const anomaly: UsageAnomaly = { kind, at: now.toISOString(), detail: { ref, invoiceId } };
  await tx
    .update(usagePeriods)
    .set({ anomalies: [...period.anomalies, anomaly] })
    .where(and(eq(usagePeriods.vendorId, vendorId), eq(usagePeriods.id, period.id)));
  await recordEvent(tx, SYSTEM, {
    action: "usage.anomaly",
    ...licenseEventBase(license, now),
    data: { periodId: period.id, meterId: period.meterId, kind, ref, invoiceId },
  });
  const name = await customerName(tx, { vendorId, mode: license.mode, customerId: license.customerId });
  await emitNotice(tx, {
    type: "usage.invoice_unpaid",
    vendorId,
    resellerId: license.resellerId,
    mode: modeOf(license.mode),
    subject: { type: "license", ref: license.id, name: name ?? license.id },
    data: { licenseId: license.id, periodId: period.id, invoiceId, problem },
    dedupeKey: `usage.invoice_unpaid:${period.id}:${kind}:${ref}`,
    at: now,
  });
  return true;
}
