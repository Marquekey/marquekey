import type { Db, Tx } from "@marquekey/db";
import { usageMeters } from "@marquekey/db/meters";
import { addHours } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { readVendorSettings } from "../infra/settings.ts";
import type { MeterRow, PeriodRow } from "./usage.rollup.ts";

export const hasOpenDispute = (period: Pick<PeriodRow, "disputedAt" | "disputeResolvedAt">) =>
  period.disputedAt !== null && period.disputeResolvedAt === null;

export function isHeldByDispute(
  period: Pick<PeriodRow, "disputedAt" | "disputeResolvedAt" | "endsAt">,
  meter: Pick<MeterRow, "holdOnDispute">,
  holdHours: number,
  now: Date,
): boolean {
  if (!meter.holdOnDispute || !hasOpenDispute(period) || period.disputedAt === null) {
    return false;
  }
  const from = period.disputedAt > period.endsAt ? period.disputedAt : period.endsAt;
  return now < addHours(from, holdHours);
}

export async function heldPeriodIds(
  tx: Db | Tx,
  vendorId: string,
  periods: readonly Pick<PeriodRow, "id" | "meterId" | "disputedAt" | "disputeResolvedAt" | "endsAt">[],
  now: Date,
): Promise<Set<string>> {
  const disputed = periods.filter(hasOpenDispute);
  const held = new Set<string>();
  if (disputed.length === 0) {
    return held;
  }
  const holdHours = (await readVendorSettings(tx, vendorId, ["metering.disputeHoldHours"]))[
    "metering.disputeHoldHours"
  ];
  const meters = await tx.select().from(usageMeters).where(eq(usageMeters.vendorId, vendorId));
  const byId = new Map(meters.map((meter) => [meter.id, meter]));
  for (const period of disputed) {
    const meter = byId.get(period.meterId);
    if (meter && isHeldByDispute(period, meter, holdHours, now)) {
      held.add(period.id);
    }
  }
  return held;
}
