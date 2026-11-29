import type { Tx } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { INTERVAL_MONTHS, storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { usagePeriods } from "@marquekey/db/usage";
import { newId } from "@marquekey/platform/ids";
import { startOfUtcMonth } from "@marquekey/platform/time";
import { and, eq, gt, inArray, type SQL, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps } from "../infra/context.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscriptions/subscriptions.service.ts";
import { includedOf, type MeterRow, type PeriodRow, recomputePeriod } from "./usage.rollup.ts";

export interface PeriodWindow {
  startsAt: Date;
  endsAt: Date;
  subscriptionId: string | null;
}

const SYSTEM = { type: "system" } as const;
const DAY_MS = 86_400_000;
const MONTHS_SCALE = 10_000;
const PERCENT_SCALE = 100;

const laterOf = (a: Date, b: Date) => (a > b ? a : b);

export function periodUnitPrice(period: Pick<PeriodRow, "unitAmount" | "discountPercent" | "months">): number | null {
  if (period.unitAmount === null) {
    return null;
  }
  const kept = BigInt(Math.round((100 - period.discountPercent) * PERCENT_SCALE));
  const months = BigInt(Math.round(period.months * MONTHS_SCALE));
  const scale = BigInt(100 * PERCENT_SCALE * MONTHS_SCALE);
  return Number((BigInt(period.unitAmount) * kept * months * 2n + scale) / (scale * 2n));
}

export function overageAmount(units: number, unitPrice: number): number {
  return Math.round(units * unitPrice);
}

export function periodChargeSql(): SQL<number> {
  const scale = 100 * PERCENT_SCALE * MONTHS_SCALE;
  const unitPrice = sql`div(${usagePeriods.unitAmount}::numeric * round((100 - ${usagePeriods.discountPercent}) * ${PERCENT_SCALE}) * round(${usagePeriods.months} * ${MONTHS_SCALE}) * 2 + ${scale}, ${scale * 2})`;
  return sql<number>`coalesce(round(${usagePeriods.overageUnits} * ${unitPrice}), 0)`;
}

export function cutMonths(startsAt: Date, cutAt: Date): number {
  const daysInMonth = new Date(Date.UTC(startsAt.getUTCFullYear(), startsAt.getUTCMonth() + 1, 0)).getUTCDate();
  const months = Math.round(((cutAt.getTime() - startsAt.getTime()) / DAY_MS / daysInMonth) * MONTHS_SCALE);
  return Math.max(1, months) / MONTHS_SCALE;
}

function calendarMonthOf(at: Date): { startsAt: Date; endsAt: Date } {
  return {
    startsAt: startOfUtcMonth(at),
    endsAt: startOfUtcMonth(at, 1),
  };
}

async function isProviderChannel(tx: Tx, license: LicenseRow): Promise<boolean> {
  const [commercial] = await tx
    .select({ channel: licenseCommercial.channel })
    .from(licenseCommercial)
    .where(
      and(
        eq(licenseCommercial.vendorId, license.vendorId),
        eq(licenseCommercial.productId, license.productId),
        eq(licenseCommercial.mode, license.mode),
        eq(licenseCommercial.licenseId, license.id),
      ),
    );
  return commercial?.channel === "provider";
}

export async function currentWindow(tx: Tx, license: LicenseRow, now: Date): Promise<PeriodWindow | null> {
  if (await isProviderChannel(tx, license)) {
    return { ...calendarMonthOf(now), subscriptionId: null };
  }
  const [subscription] = await tx
    .select({
      id: subscriptions.id,
      startsAt: subscriptions.currentPeriodStart,
      endsAt: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, license.vendorId),
        eq(subscriptions.licenseId, license.id),
        eq(subscriptions.kind, "license"),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      ),
    )
    .limit(1);
  if (!subscription) {
    return { ...calendarMonthOf(now), subscriptionId: null };
  }
  const { startsAt, endsAt } = subscription;
  if (!startsAt || !endsAt || now < startsAt || now >= endsAt) {
    return null;
  }
  return { startsAt, endsAt, subscriptionId: subscription.id };
}

async function frozenTerms(tx: Tx, license: LicenseRow, subscriptionId: string | null) {
  const none = { months: 1, discountPercent: 0 };
  if (subscriptionId === null) {
    return none;
  }
  const scope = and(
    eq(licenseCommercial.vendorId, license.vendorId),
    eq(licenseCommercial.productId, license.productId),
    eq(licenseCommercial.mode, license.mode),
    eq(licenseCommercial.licenseId, license.id),
  );
  const [commercial] = await tx.select({ interval: licenseCommercial.interval }).from(licenseCommercial).where(scope);
  const interval = commercial?.interval;
  if (!interval) {
    return none;
  }
  const [settings] = await tx
    .select({ intervals: storeSettings.intervals })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, license.vendorId),
        eq(storeSettings.productId, license.productId),
        eq(storeSettings.mode, license.mode),
      ),
    );
  const discountPercent = settings?.intervals.find((entry) => entry.interval === interval)?.discountPercent ?? 0;
  return { months: INTERVAL_MONTHS[interval], discountPercent };
}

async function closeForNext(tx: Tx, open: PeriodRow, meter: MeterRow, nextStart: Date, now: Date) {
  const isCut = nextStart < open.endsAt;
  const [closing] = await tx
    .update(usagePeriods)
    .set({
      status: "closing",
      endsAt: isCut ? nextStart : open.endsAt,
      months: isCut ? cutMonths(open.startsAt, nextStart) : open.months,
    })
    .where(and(eq(usagePeriods.vendorId, open.vendorId), eq(usagePeriods.id, open.id)))
    .returning();
  if (closing && isCut) {
    await recomputePeriod(tx, closing, { key: meter.key, days: [], now, included: null });
  }
}

export async function openUsagePeriod(
  deps: Deps,
  tx: Tx,
  input: { license: LicenseRow; meter: MeterRow; window: PeriodWindow },
): Promise<PeriodRow | null> {
  const { license, meter, window } = input;
  const now = deps.now();
  const startsAt = laterOf(window.startsAt, meter.createdAt);
  if (startsAt >= window.endsAt) {
    return null;
  }
  const [open] = await tx
    .select()
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, license.vendorId),
        eq(usagePeriods.licenseId, license.id),
        eq(usagePeriods.meterId, meter.id),
        eq(usagePeriods.status, "open"),
      ),
    )
    .for("update");
  if (open && open.startsAt >= startsAt) {
    return null;
  }
  if (open) {
    await closeForNext(tx, open, meter, startsAt, now);
  }
  const terms = await frozenTerms(tx, license, window.subscriptionId);
  const [inserted] = await tx
    .insert(usagePeriods)
    .values({
      id: newId("upd_", now),
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      licenseId: license.id,
      meterId: meter.id,
      subscriptionId: window.subscriptionId,
      startsAt,
      endsAt: window.endsAt,
      unitAmount: meter.unitAmount,
      months: terms.months,
      discountPercent: terms.discountPercent,
      included: await includedOf(deps, tx, license, meter),
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted) {
    return null;
  }
  await recordEvent(tx, SYSTEM, {
    action: "usage.period_opened",
    ...licenseEventBase(license, now),
    data: {
      periodId: inserted.id,
      meterId: meter.id,
      startsAt: startsAt.toISOString(),
      endsAt: window.endsAt.toISOString(),
    },
  });
  return recomputePeriod(tx, inserted, { key: meter.key, days: null, now, included: null });
}

export async function followSubscriptionPeriod(
  deps: Deps,
  tx: Tx,
  subscription: { id: string; vendorId: string; licenseId: string | null },
  window: { startsAt: Date; endsAt: Date },
) {
  if (subscription.licenseId === null) {
    return;
  }
  const [license] = await tx
    .select()
    .from(licenses)
    .where(and(eq(licenses.vendorId, subscription.vendorId), eq(licenses.id, subscription.licenseId)));
  if (!license || license.status === "revoked") {
    return;
  }
  const meters = await tx
    .select()
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, license.vendorId),
        eq(usageMeters.productId, license.productId),
        eq(usageMeters.mode, license.mode),
        eq(usageMeters.status, "active"),
      ),
    );
  for (const meter of meters) {
    await openUsagePeriod(deps, tx, { license, meter, window: { ...window, subscriptionId: subscription.id } });
  }
}

export async function raisePrepaidQuantity(tx: Tx, period: PeriodRow, quantity: number): Promise<PeriodRow> {
  if (quantity <= period.prepaidQuantity) {
    return period;
  }
  const value = period.overrideValue ?? period.observedMax;
  const [updated] = await tx
    .update(usagePeriods)
    .set({ prepaidQuantity: quantity, overageUnits: Math.max(0, value - period.included - quantity) })
    .where(
      and(
        eq(usagePeriods.vendorId, period.vendorId),
        eq(usagePeriods.id, period.id),
        inArray(usagePeriods.status, ["open", "closing"]),
      ),
    )
    .returning();
  return updated ?? period;
}

export async function raiseBilledPrepaid(
  tx: Tx,
  subscription: { id: string; vendorId: string; licenseId: string },
  startsAt: Date,
  billed: Record<string, number>,
) {
  for (const [meterId, quantity] of Object.entries(billed)) {
    const [period] = await tx
      .select()
      .from(usagePeriods)
      .where(
        and(
          eq(usagePeriods.vendorId, subscription.vendorId),
          eq(usagePeriods.licenseId, subscription.licenseId),
          eq(usagePeriods.meterId, meterId),
          eq(usagePeriods.subscriptionId, subscription.id),
          eq(usagePeriods.startsAt, startsAt),
          eq(usagePeriods.status, "open"),
        ),
      )
      .for("update");
    if (period) {
      await raisePrepaidQuantity(tx, period, quantity);
    }
  }
}

const UNFINISHED_STATUSES: readonly PeriodRow["status"][] = ["open", "closing", "billing"];

export async function settleArchivingMeter(tx: Tx, meter: MeterRow, now: Date) {
  if (meter.status !== "archiving") {
    return;
  }
  const [pending] = await tx
    .select({ id: usagePeriods.id })
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, meter.vendorId),
        eq(usagePeriods.meterId, meter.id),
        inArray(usagePeriods.status, [...UNFINISHED_STATUSES]),
      ),
    )
    .limit(1);
  if (pending) {
    return;
  }
  const [archived] = await tx
    .update(usageMeters)
    .set({ status: "archived", archivedAt: now })
    .where(
      and(eq(usageMeters.vendorId, meter.vendorId), eq(usageMeters.id, meter.id), eq(usageMeters.status, "archiving")),
    )
    .returning();
  if (!archived) {
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "meter.archived",
    vendorId: meter.vendorId,
    productId: meter.productId,
    mode: meter.mode,
    at: now,
    data: { meterId: meter.id, key: meter.key, status: "archived", forced: false, exportedPeriods: 0 },
  });
}

export async function closeWithoutCharge(
  tx: Tx,
  row: { period: PeriodRow; meter: MeterRow; license: LicenseRow },
  outcome: { status: "exported" | "skipped"; reason: string | null; now: Date },
) {
  const { period, license, meter } = row;
  const { now, reason } = outcome;
  const anomalies =
    reason === null ? [] : [{ kind: "skipped", at: now.toISOString(), detail: { ref: reason, reason } }];
  const [closed] = await tx
    .update(usagePeriods)
    .set({ status: outcome.status, closedAt: now, anomalies: [...period.anomalies, ...anomalies] })
    .where(
      and(
        eq(usagePeriods.vendorId, period.vendorId),
        eq(usagePeriods.id, period.id),
        inArray(usagePeriods.status, [...UNFINISHED_STATUSES]),
      ),
    )
    .returning();
  if (!closed) {
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "usage.period_closed",
    ...licenseEventBase(license, now),
    data: {
      periodId: closed.id,
      meterId: closed.meterId,
      status: outcome.status,
      observedMax: closed.observedMax,
      overageUnits: closed.overageUnits,
      estimated: closed.estimated,
      ...(reason === null ? {} : { reason }),
    },
  });
  await settleArchivingMeter(tx, meter, now);
}

export async function skipSubscriptionPeriods(
  tx: Tx,
  subscription: { vendorId: string; id: string },
  input: { reason: string; endedAt: Date | null; now: Date },
) {
  const rows = await tx
    .select({ period: usagePeriods, meter: usageMeters, license: licenses })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .where(
      and(
        eq(usagePeriods.vendorId, subscription.vendorId),
        eq(usagePeriods.subscriptionId, subscription.id),
        inArray(usagePeriods.status, ["open", "closing"]),
        input.endedAt === null ? undefined : gt(usagePeriods.endsAt, input.endedAt),
      ),
    )
    .orderBy(usagePeriods.startsAt)
    .for("update", { of: usagePeriods });
  for (const row of rows) {
    await closeWithoutCharge(tx, row, { status: "skipped", reason: input.reason, now: input.now });
  }
  return rows.length;
}

export async function skipRevokedPeriods(tx: Tx, vendorId: string, now: Date) {
  const rows = await tx
    .select({ period: usagePeriods, meter: usageMeters, license: licenses })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .where(
      and(
        eq(usagePeriods.vendorId, vendorId),
        inArray(usagePeriods.status, ["open", "closing"]),
        eq(licenses.status, "revoked"),
        gt(
          usagePeriods.endsAt,
          sql`coalesce((select max(e.at) from ${events} e where e.vendor_id = ${licenses.vendorId}
            and e.license_id = ${licenses.id} and e.action = 'license.revoked'), ${licenses.updatedAt})`,
        ),
      ),
    )
    .orderBy(usagePeriods.startsAt)
    .for("update", { of: usagePeriods });
  for (const row of rows) {
    await closeWithoutCharge(tx, row, { status: "skipped", reason: "license_revoked", now });
  }
  return rows.length;
}

export async function markRenewalInvoice(
  tx: Tx,
  subscription: { vendorId: string; id: string },
  startsAt: Date,
  invoiceId: string,
): Promise<string[]> {
  const marked = await tx
    .update(usagePeriods)
    .set({ renewalInvoiceId: invoiceId })
    .where(
      and(
        eq(usagePeriods.vendorId, subscription.vendorId),
        eq(usagePeriods.subscriptionId, subscription.id),
        eq(usagePeriods.endsAt, startsAt),
        inArray(usagePeriods.status, ["closing", "billing"]),
      ),
    )
    .returning({ id: usagePeriods.id });
  return marked.map((row) => row.id).sort();
}
