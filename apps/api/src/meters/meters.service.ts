import type { Db, Tx } from "@marquekey/db";
import { type MeterStatus, usageMeters } from "@marquekey/db/meters";
import { planEntitlements, plans } from "@marquekey/db/plans";
import { type UsagePeriodStatus, usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import { billPeriod } from "../enterprise/metering/metering.close.ts";
import { removeMeterItems } from "../enterprise/metering/metering.subscription.ts";
import { assertCanPrice } from "../enterprise/metering/meters.pricing.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError, failureOf, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { writableProduct } from "../prices/prices.scope.ts";

export type MeterRow = typeof usageMeters.$inferSelect;

const METERS_ORDER: Keyset = { sort: usageMeters.createdAt, id: usageMeters.id, direction: "asc" };

const UNFINISHED = ["open", "closing", "billing"] as const;

export function meterView(row: MeterRow, plansLimiting: number) {
  return {
    id: row.id,
    productId: row.productId,
    key: row.key,
    labels: row.labels,
    unitLabels: row.unitLabels,
    billingMode: row.billingMode,
    includedDefault: row.includedDefault,
    unitAmount: row.unitAmount,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    adjustNextPeriod: row.adjustNextPeriod,
    billFinalPeriod: row.billFinalPeriod,
    holdOnDispute: row.holdOnDispute,
    floorFromLimit: row.floorFromLimit,
    status: row.status,
    plansLimiting,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

function visible(principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "productIds">): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(usageMeters.vendorId, principal.vendorId),
    eq(usageMeters.mode, principal.mode),
    ids ? inArray(usageMeters.productId, [...ids]) : undefined,
  );
}

async function ownedMeter(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(usageMeters)
    .where(and(visible(principal), eq(usageMeters.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("meter not found"));
  }
  return row;
}

async function plansLimitingByKey(db: Db | Tx, rows: readonly MeterRow[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const [first] = rows;
  if (!first) {
    return result;
  }
  const counted = await db
    .select({ productId: planEntitlements.productId, key: planEntitlements.key, total: count() })
    .from(planEntitlements)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, planEntitlements.vendorId),
        eq(plans.productId, planEntitlements.productId),
        eq(plans.mode, planEntitlements.mode),
        eq(plans.id, planEntitlements.planId),
      ),
    )
    .where(
      and(
        eq(planEntitlements.vendorId, first.vendorId),
        eq(planEntitlements.mode, first.mode),
        eq(planEntitlements.kind, "limit"),
        isNull(plans.archivedAt),
        inArray(planEntitlements.productId, [...new Set(rows.map((row) => row.productId))]),
        inArray(planEntitlements.key, [...new Set(rows.map((row) => row.key))]),
      ),
    )
    .groupBy(planEntitlements.productId, planEntitlements.key);
  for (const row of counted) {
    result.set(`${row.productId}:${row.key}`, row.total);
  }
  return result;
}

async function viewOf(db: Db | Tx, row: MeterRow) {
  const limiting = await plansLimitingByKey(db, [row]);
  return meterView(row, limiting.get(`${row.productId}:${row.key}`) ?? 0);
}

export async function listMeters(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined; status?: MeterStatus | "all" | undefined },
) {
  const window = await pageWindow(deps.db, request, "mtr_");
  const status = request.status ?? "active";
  const rows = await deps.db
    .select()
    .from(usageMeters)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(usageMeters.productId, request.productId),
        status === "all" ? undefined : eq(usageMeters.status, status),
        afterPosition(window, METERS_ORDER),
      ),
    )
    .orderBy(...orderOf(METERS_ORDER))
    .limit(window.limit + 1);
  const limiting = await plansLimitingByKey(deps.db, rows.slice(0, window.limit));
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => meterView(row, limiting.get(`${row.productId}:${row.key}`) ?? 0),
  );
}

export async function getMeter(deps: Deps, principal: Principal, id: string) {
  return viewOf(deps.db, await ownedMeter(deps.db, principal, id));
}

export interface MeterTerms {
  labels: Record<string, string>;
  unitLabels: Record<string, string>;
  includedDefault: number | null;
  unitAmount: number | null;
  minQuantity: number;
  maxQuantity: number | null;
  adjustNextPeriod: boolean;
  billFinalPeriod: boolean;
  holdOnDispute: boolean;
  floorFromLimit: boolean;
}

type LabelsInput = Record<string, string | undefined>;

export type MeterInput = Partial<Omit<MeterTerms, "labels" | "unitLabels">> & {
  key: string;
  labels?: LabelsInput | undefined;
  unitLabels?: LabelsInput | undefined;
};

function cleanLabels(labels: LabelsInput | undefined): Record<string, string> | undefined {
  return (
    labels &&
    (Object.fromEntries(Object.entries(labels).filter(([, text]) => text !== undefined)) as Record<string, string>)
  );
}

const keyInUse = () =>
  new AppError("meter_key_in_use", defineMessage("There is already an active meter with this key"));

function assertQuantities(terms: Pick<MeterTerms, "minQuantity" | "maxQuantity">) {
  if (terms.maxQuantity !== null && terms.maxQuantity < terms.minQuantity) {
    throw new AppError(
      "invalid_request",
      defineMessage("maxQuantity cannot be lower than minQuantity"),
      {},
      { setting: "maxQuantity" },
    );
  }
}

export async function createMeter(deps: Deps, principal: Principal, productId: string, input: MeterInput) {
  const now = deps.now();
  await ownedProduct(deps.db, principal, productId);
  const terms: MeterTerms = {
    labels: cleanLabels(input.labels) ?? {},
    unitLabels: cleanLabels(input.unitLabels) ?? {},
    includedDefault: input.includedDefault ?? null,
    unitAmount: input.unitAmount ?? null,
    minQuantity: input.minQuantity ?? 0,
    maxQuantity: input.maxQuantity ?? null,
    adjustNextPeriod: input.adjustNextPeriod ?? true,
    billFinalPeriod: input.billFinalPeriod ?? true,
    holdOnDispute: input.holdOnDispute ?? false,
    floorFromLimit: input.floorFromLimit ?? false,
  };
  assertQuantities(terms);
  await assertLanguageCount(deps.db, { labels: terms.labels, unitLabels: terms.unitLabels });
  if (terms.unitAmount !== null) {
    await assertCanPrice(deps, { vendorId: principal.vendorId, productId, mode: principal.mode });
  }
  try {
    return await deps.db.transaction(async (tx) => {
      const scope = await writableProduct(tx, principal, productId);
      const [taken] = await tx
        .select({ id: usageMeters.id })
        .from(usageMeters)
        .where(
          and(
            eq(usageMeters.vendorId, scope.vendorId),
            eq(usageMeters.productId, scope.productId),
            eq(usageMeters.mode, scope.mode),
            eq(usageMeters.key, input.key),
            inArray(usageMeters.status, ["active", "archiving"]),
          ),
        );
      if (taken) {
        throw keyInUse();
      }
      const [row] = await tx
        .insert(usageMeters)
        .values({ id: newId("mtr_", now), ...scope, key: input.key, ...terms, createdAt: now })
        .returning();
      const created = row as MeterRow;
      await recordForPrincipal(tx, principal, {
        action: "meter.created",
        ...scope,
        at: now,
        data: { meterId: created.id, key: created.key, priced: created.unitAmount !== null },
      });
      return viewOf(tx, created);
    });
  } catch (error) {
    throw isUniqueViolation(error) ? keyInUse() : error;
  }
}

export type MeterPatch = Partial<Omit<MeterTerms, "labels" | "unitLabels">> & {
  labels?: LabelsInput | undefined;
  unitLabels?: LabelsInput | undefined;
};

export async function updateMeter(deps: Deps, principal: Principal, id: string, patch: MeterPatch) {
  const now = deps.now();
  const current = await ownedMeter(deps.db, principal, id);
  if (patch.unitAmount !== undefined && patch.unitAmount !== current.unitAmount) {
    await assertCanPrice(deps, { vendorId: current.vendorId, productId: current.productId, mode: current.mode });
  }
  return deps.db.transaction(async (tx) => {
    const before = await ownedMeter(tx, principal, id, "update");
    if (before.status !== "active") {
      throw new AppError("invalid_request", defineMessage("an archived meter cannot be edited"));
    }
    const merged: MeterTerms = {
      labels: cleanLabels(patch.labels) ?? before.labels,
      unitLabels: cleanLabels(patch.unitLabels) ?? before.unitLabels,
      includedDefault: patch.includedDefault === undefined ? before.includedDefault : patch.includedDefault,
      unitAmount: patch.unitAmount === undefined ? before.unitAmount : patch.unitAmount,
      minQuantity: patch.minQuantity ?? before.minQuantity,
      maxQuantity: patch.maxQuantity === undefined ? before.maxQuantity : patch.maxQuantity,
      adjustNextPeriod: patch.adjustNextPeriod ?? before.adjustNextPeriod,
      billFinalPeriod: patch.billFinalPeriod ?? before.billFinalPeriod,
      holdOnDispute: patch.holdOnDispute ?? before.holdOnDispute,
      floorFromLimit: patch.floorFromLimit ?? before.floorFromLimit,
    };
    assertQuantities(merged);
    await assertLanguageCount(tx, { labels: merged.labels, unitLabels: merged.unitLabels });
    const changed = (Object.keys(merged) as (keyof MeterTerms)[]).filter(
      (name) => JSON.stringify(merged[name]) !== JSON.stringify(before[name]),
    );
    if (changed.length === 0) {
      return viewOf(tx, before);
    }
    const [row] = await tx.update(usageMeters).set(merged).where(eq(usageMeters.id, id)).returning();
    await recordForPrincipal(tx, principal, {
      action: "meter.updated",
      vendorId: before.vendorId,
      productId: before.productId,
      mode: before.mode,
      at: now,
      data: { meterId: id, changed },
    });
    return viewOf(tx, row as MeterRow);
  });
}

export async function archiveMeter(deps: Deps, principal: Principal, id: string, force: boolean) {
  const now = deps.now();
  const first = await ownedMeter(deps.db, principal, id);
  const licensed = (await capabilityStatus(deps, "usage.metering", first.vendorId)) === "enabled";
  const forced: string[] = [];
  const archived = await deps.db.transaction(async (tx) => {
    const before = await ownedMeter(tx, principal, id, "update");
    if (before.status === "archived") {
      return viewOf(tx, before);
    }
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const periodsOf = (statuses: readonly UsagePeriodStatus[]) =>
      and(
        eq(usagePeriods.vendorId, before.vendorId),
        eq(usagePeriods.meterId, id),
        inArray(usagePeriods.status, [...statuses]),
      );
    const cutAt = sql`greatest(${usagePeriods.startsAt} + interval '1 second', least(${usagePeriods.endsAt}, ${now.toISOString()}::timestamptz))`;
    let exported = 0;
    if (force) {
      const billable = before.unitAmount !== null && licensed;
      if (billable) {
        const claimed = await tx
          .update(usagePeriods)
          .set({ status: "billing", billingPath: "separate_invoice", endsAt: cutAt })
          .where(and(periodsOf(["open"]), isNotNull(usagePeriods.subscriptionId)))
          .returning({ id: usagePeriods.id });
        forced.push(...claimed.map((row) => row.id));
        await tx
          .update(usagePeriods)
          .set({
            status: "closing",
            endsAt: cutAt,
          })
          .where(periodsOf(["open"]));
      } else {
        const closed = await tx
          .update(usagePeriods)
          .set({
            status: "exported",
            closedAt: now,
            endsAt: cutAt,
          })
          .where(periodsOf(["open", "closing"]))
          .returning();
        exported = closed.length;
        for (const period of closed) {
          await recordForPrincipal(tx, principal, {
            action: "usage.period_closed",
            ...scope,
            licenseId: period.licenseId,
            at: now,
            data: {
              periodId: period.id,
              meterId: id,
              status: "exported",
              observedMax: period.observedMax,
              overageUnits: period.overageUnits,
              estimated: period.estimated,
            },
          });
        }
      }
    }
    const [pending] = await tx.select({ total: count() }).from(usagePeriods).where(periodsOf(UNFINISHED));
    const unfinished = pending?.total ?? 0;
    if (unfinished > 0 && !force && before.status === "archiving") {
      throw new AppError(
        "meter_has_open_periods",
        defineMessage("The meter has open usage periods"),
        {},
        { openPeriods: unfinished },
      );
    }
    const status: MeterStatus = unfinished > 0 ? "archiving" : "archived";
    const [row] = await tx
      .update(usageMeters)
      .set({ status, archivedAt: status === "archived" ? now : null })
      .where(eq(usageMeters.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "meter.archived",
      ...scope,
      at: now,
      data: { meterId: id, key: before.key, status, forced: force, exportedPeriods: exported },
    });
    return viewOf(tx, row as MeterRow);
  });
  for (const periodId of forced) {
    await billPeriod(deps, periodId).catch((error: unknown) => {
      deps.log("metering.close_failed", { meterId: id, periodId, ...failureOf(error) });
    });
  }
  await removeMeterItems(deps, first);
  return archived;
}

export async function seenKeys(
  deps: Deps,
  principal: Principal,
  productId: string,
  window: { days: number; limit: number },
) {
  await ownedProduct(deps.db, principal, productId);
  const since = addDays(deps.now(), -window.days);
  const rows = await deps.db.execute<{ key: string }>(sql`
    select distinct k as key
    from usage_reports r, jsonb_object_keys(r.usage) as k
    where r.vendor_id = ${principal.vendorId}
      and r.product_id = ${productId}
      and r.mode = ${principal.mode}
      and r.received_at >= ${since.toISOString()}::timestamptz
    order by k
    limit ${window.limit}
  `);
  return { keys: rows.map((row) => row.key) };
}
