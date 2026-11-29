import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { subscriptions } from "@marquekey/db/subscriptions";
import { usagePeriods } from "@marquekey/db/usage";
import { addHours } from "@marquekey/platform/time";
import { and, eq, gt, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import type { Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { failureOf } from "../infra/errors.ts";
import { instanceSetting, readVendorSettings } from "../infra/settings.ts";
import { heldPeriodIds } from "./usage.hold.ts";
import { closeWithoutCharge, currentWindow, openUsagePeriod, skipRevokedPeriods } from "./usage.periods.ts";
import { lockedPeriod, type PeriodRow, rollupVendor, settlePeriod, vendorsWithPeriods } from "./usage.rollup.ts";

const RENEWAL_DRAFT_HOURS = 1;

export async function openDuePeriods(deps: Deps): Promise<number> {
  const now = deps.now();
  const batchSize = await instanceSetting(deps.db, "usage.openBatchSize");
  let opened = 0;
  let after: { licenseId: string; meterId: string } | null = null;
  for (;;) {
    const due = await deps.db
      .select({ license: licenses, meter: usageMeters })
      .from(licenses)
      .innerJoin(
        usageMeters,
        and(
          eq(usageMeters.vendorId, licenses.vendorId),
          eq(usageMeters.productId, licenses.productId),
          eq(usageMeters.mode, licenses.mode),
          eq(usageMeters.status, "active"),
        ),
      )
      .where(
        and(
          inArray(licenses.status, ["active", "suspended"]),
          or(isNull(licenses.contractEndsAt), gt(licenses.contractEndsAt, now)),
          after ? sql`(${licenses.id}, ${usageMeters.id}) > (${after.licenseId}, ${after.meterId})` : undefined,
          notExists(
            deps.db
              .select({ id: usagePeriods.id })
              .from(usagePeriods)
              .where(
                and(
                  eq(usagePeriods.vendorId, licenses.vendorId),
                  eq(usagePeriods.licenseId, licenses.id),
                  eq(usagePeriods.meterId, usageMeters.id),
                  eq(usagePeriods.status, "open"),
                ),
              ),
          ),
        ),
      )
      .orderBy(licenses.id, usageMeters.id)
      .limit(batchSize);
    for (const { license, meter } of due) {
      const scoped = await withVendor(deps, license.vendorId);
      try {
        const period = await scoped.db.transaction(async (tx) => {
          const window = await currentWindow(tx, license, now);
          return window === null ? null : openUsagePeriod(scoped, tx, { license, meter, window });
        });
        opened += period === null ? 0 : 1;
      } catch (error) {
        deps.log("usage.periods.open_failed", { licenseId: license.id, meterId: meter.id, ...failureOf(error) });
      }
    }
    const last = due.at(-1);
    if (!last || due.length < batchSize) {
      return opened;
    }
    after = { licenseId: last.license.id, meterId: last.meter.id };
  }
}

export async function rollupUsagePeriods(deps: Deps): Promise<number> {
  let recomputed = 0;
  for (const vendorId of await vendorsWithPeriods(deps.db, ["open", "closing"])) {
    recomputed += await rollupVendor(await withVendor(deps, vendorId), vendorId);
  }
  return recomputed;
}

async function isFinalPeriod(tx: Tx, period: PeriodRow): Promise<boolean> {
  if (period.subscriptionId === null) {
    return false;
  }
  const [subscription] = await tx
    .select({ status: subscriptions.status, startsAt: subscriptions.currentPeriodStart })
    .from(subscriptions)
    .where(and(eq(subscriptions.vendorId, period.vendorId), eq(subscriptions.id, period.subscriptionId)));
  if (subscription?.status !== "canceled") {
    return false;
  }
  return subscription.startsAt === null || period.endsAt > subscription.startsAt;
}

async function settleEnded(tx: Tx, id: string, input: { now: Date; isLicensed: boolean; graceHours: number }) {
  const { now, isLicensed } = input;
  const row = await lockedPeriod(tx, id, "closing");
  if (!row) {
    return;
  }
  const period = await settlePeriod(tx, row, input.graceHours, now);
  const settled = { ...row, period };
  if (!isLicensed || period.subscriptionId === null || period.unitAmount === null) {
    await closeWithoutCharge(tx, settled, { status: "exported", reason: null, now });
    return;
  }
  const isFinal = await isFinalPeriod(tx, period);
  if (isFinal && !row.meter.billFinalPeriod) {
    await closeWithoutCharge(tx, settled, { status: "skipped", reason: "final_period_not_billed", now });
    return;
  }
  await tx
    .update(usagePeriods)
    .set({ status: "billing", billingPath: isFinal ? "final" : "separate_invoice" })
    .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)));
}

async function tickVendor(deps: Deps, vendorId: string, now: Date) {
  await deps.db.transaction((tx) => skipRevokedPeriods(tx, vendorId, now));
  await deps.db
    .update(usagePeriods)
    .set({ status: "closing" })
    .where(and(eq(usagePeriods.vendorId, vendorId), eq(usagePeriods.status, "open"), lte(usagePeriods.endsAt, now)));
  const graceHours = (await readVendorSettings(deps.db, vendorId, ["metering.lateReportGraceHours"]))[
    "metering.lateReportGraceHours"
  ];
  const ended = await deps.db
    .select()
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, vendorId),
        eq(usagePeriods.status, "closing"),
        lte(usagePeriods.endsAt, addHours(now, -graceHours)),
        or(isNull(usagePeriods.subscriptionId), lte(usagePeriods.endsAt, addHours(now, -RENEWAL_DRAFT_HOURS))),
      ),
    );
  const isLicensed = (await capabilityStatus(deps, "usage.metering", vendorId)) === "enabled";
  const held = await heldPeriodIds(deps.db, vendorId, ended, now);
  for (const { id } of ended) {
    if (held.has(id)) {
      continue;
    }
    try {
      await deps.db.transaction((tx) => settleEnded(tx, id, { now, isLicensed, graceHours }));
    } catch (error) {
      deps.log("usage.periods.tick_failed", { vendorId, periodId: id, ...failureOf(error) });
    }
  }
}

export async function tickUsagePeriods(deps: Deps): Promise<void> {
  const now = deps.now();
  for (const vendorId of await vendorsWithPeriods(deps.db, ["open", "closing"])) {
    await tickVendor(await withVendor(deps, vendorId), vendorId, now);
  }
  await openDuePeriods(deps);
}
