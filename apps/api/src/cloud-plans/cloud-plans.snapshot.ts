import type { Tx } from "@marquekey/db";
import { vendorPlans } from "@marquekey/db/cloud-plans";
import { activeLicenseSnapshots } from "@marquekey/db/cloud-usage";
import { vendors } from "@marquekey/db/vendors";
import { addDays, monthsBefore } from "@marquekey/platform/time";
import { and, eq, isNotNull, isNull, lt, ne, notInArray, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { settleVendorStatus } from "../cloud-vendors/cloud-vendors.service.ts";
import type { BaseDeps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { countActiveLicenses } from "./cloud-plans.active.ts";
import { appliedPlanOf } from "./cloud-plans.service.ts";

const SYSTEM = { type: "system" } as const;

function usagePercent(active: number, limit: number): number {
  if (limit <= 0) {
    return active > 0 ? 100 : 0;
  }
  return Math.floor((active * 100) / limit);
}

export async function refreshActiveLicenses(deps: BaseDeps, vendorId: string): Promise<void> {
  const scoped = await withVendor(deps, vendorId);
  await scoped.db.transaction(async (tx) => {
    const now = deps.now();
    const day = now.toISOString().slice(0, 10);
    const active = await countActiveLicenses(tx, vendorId, now);
    const productIds = [...active.byProduct.keys()];
    await tx
      .delete(activeLicenseSnapshots)
      .where(
        and(
          eq(activeLicenseSnapshots.vendorId, vendorId),
          eq(activeLicenseSnapshots.day, day),
          isNotNull(activeLicenseSnapshots.productId),
          productIds.length > 0 ? notInArray(activeLicenseSnapshots.productId, productIds) : undefined,
        ),
      );
    const rows = [
      { productId: null, activeLicenses: active.total },
      ...productIds.map((productId) => ({ productId, activeLicenses: active.byProduct.get(productId) ?? 0 })),
    ].map((row) => ({ vendorId, day, computedAt: now, ...row }));
    await tx
      .insert(activeLicenseSnapshots)
      .values(rows)
      .onConflictDoUpdate({
        target: [activeLicenseSnapshots.vendorId, activeLicenseSnapshots.day, activeLicenseSnapshots.productId],
        set: { activeLicenses: sql`excluded.active_licenses`, computedAt: now },
      });
    await settleOverLimit(tx, vendorId, active.total, now);
    await settleVendorStatus(tx, vendorId, now);
  });
}

async function settleOverLimit(tx: Tx, vendorId: string, total: number, now: Date) {
  const {
    "cloud.plans.enforced": enforced,
    "cloud.overLimit.noticePercents": thresholds,
    "cloud.overLimit.graceDays": graceDays,
  } = await readSettings(tx, ["cloud.plans.enforced", "cloud.overLimit.noticePercents", "cloud.overLimit.graceDays"]);
  if (!enforced) {
    return;
  }
  const plan = await appliedPlanOf(tx, vendorId, now);
  if (!plan) {
    return;
  }
  const limit = plan.maxActiveLicenses;
  const percent = usagePercent(total, limit);
  const isOver = percent >= 100;
  let overSince = plan.overLimitSince;
  if (isOver && overSince === null) {
    overSince = now;
    await tx
      .update(vendorPlans)
      .set({ overLimitSince: now })
      .where(and(eq(vendorPlans.vendorId, vendorId), isNull(vendorPlans.overLimitSince)));
  } else if (!isOver && overSince !== null) {
    overSince = null;
    await tx.update(vendorPlans).set({ overLimitSince: null }).where(eq(vendorPlans.vendorId, vendorId));
  }
  const reached = thresholds.filter((threshold) => percent >= threshold);
  const highest = reached.length > 0 ? Math.max(...reached) : null;
  if (highest === null) {
    return;
  }
  const graceEndsAt = overSince === null ? null : addDays(overSince, graceDays);
  const [vendor] = await tx.select({ name: vendors.name }).from(vendors).where(eq(vendors.id, vendorId));
  const episode = overSince === null ? now.toISOString().slice(0, 7) : overSince.toISOString();
  const noticeId = await emitNotice(tx, {
    type: "vendor.plan_usage",
    vendorId,
    resellerId: null,
    mode: "live",
    severity: isOver ? "critical" : "warning",
    subject: { type: "vendor", ref: vendorId, name: vendor?.name ?? vendorId },
    dedupeKey: `vendor.plan_usage:${highest}:${episode}`,
    data: { percent: highest, activeLicenses: total, limit, graceEndsAt: graceEndsAt?.toISOString() ?? null },
    at: now,
  });
  if (isOver && noticeId !== null && graceEndsAt !== null) {
    await recordEvent(tx, SYSTEM, {
      action: "vendor.over_limit",
      vendorId,
      at: now,
      data: { activeLicenses: total, limit, graceEndsAt: graceEndsAt.toISOString() },
    });
  }
}

export async function snapshotActiveLicenses(deps: BaseDeps): Promise<number> {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    return 0;
  }
  const rows = await deps.db
    .select({ vendorId: vendorPlans.vendorId })
    .from(vendorPlans)
    .innerJoin(vendors, eq(vendors.id, vendorPlans.vendorId))
    .where(ne(vendors.status, "deleted"));
  for (const { vendorId } of rows) {
    await refreshActiveLicenses(deps, vendorId);
  }
  const months = await instanceSetting(deps.db, "cloud.snapshots.retentionMonths");
  const cutoff = monthsBefore(deps.now(), months).toISOString().slice(0, 10);
  await deps.db.delete(activeLicenseSnapshots).where(lt(activeLicenseSnapshots.day, cutoff));
  return rows.length;
}
