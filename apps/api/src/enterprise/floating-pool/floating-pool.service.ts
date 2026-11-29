import type { Db, Tx } from "@marquekey/db";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { defineMessage } from "@marquekey/i18n";
import { and, count, eq, gt, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import {
  assertCapabilityEnabled,
  capabilityLimit,
  capabilityStatus,
  limitReachedInTransaction,
} from "../../capabilities/capabilities.service.ts";
import type { Actor, Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";

export type LeaseRow = typeof floatingLeases.$inferSelect;
export type LeaseVia = "instance" | "vendor" | "activation" | "plan_changed" | "license_revoked";

type LicenseRow = typeof licenses.$inferSelect;
type PlanRef = Pick<LicenseRow, "vendorId" | "productId" | "mode" | "planId">;
type PoolRef = Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">;
type ActivationRef = { vendorId: string; id: string };

interface LeaseEventBase {
  vendorId: string;
  productId: string;
  mode: string;
  at: Date;
  licenseId: string;
  customerId: string;
  resellerId: string | null;
}

export function leaseEventBase(license: PoolRef & Pick<LicenseRow, "customerId" | "resellerId">, at: Date) {
  return {
    vendorId: license.vendorId,
    productId: license.productId,
    mode: license.mode,
    at,
    licenseId: license.id,
    customerId: license.customerId,
    resellerId: license.resellerId,
  };
}

export function leaseNotFound() {
  return new AppError("lease_not_found", defineMessage("this instance has no live lease"));
}

export async function isFloatingPlan(db: Db | Tx, license: PlanRef, lock?: "share"): Promise<boolean> {
  const query = db
    .select({ licensingModel: plans.licensingModel })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, license.vendorId),
        eq(plans.productId, license.productId),
        eq(plans.mode, license.mode),
        eq(plans.id, license.planId),
      ),
    );
  const [plan] = lock ? await query.for(lock) : await query;
  return plan?.licensingModel === "floating";
}

function isLive(at: Date) {
  return and(isNull(floatingLeases.releasedAt), gt(floatingLeases.expiresAt, at));
}

export async function liveLeaseOf(db: Db | Tx, activation: ActivationRef, at: Date): Promise<LeaseRow | null> {
  const [lease] = await db
    .select()
    .from(floatingLeases)
    .where(
      and(eq(floatingLeases.vendorId, activation.vendorId), eq(floatingLeases.activationId, activation.id), isLive(at)),
    );
  return lease ?? null;
}

export async function everLeased(db: Db | Tx, activation: ActivationRef): Promise<boolean> {
  const [lease] = await db
    .select({ id: floatingLeases.id })
    .from(floatingLeases)
    .where(and(eq(floatingLeases.vendorId, activation.vendorId), eq(floatingLeases.activationId, activation.id)))
    .limit(1);
  return lease !== undefined;
}

export async function liveLeaseCount(tx: Tx, license: PoolRef, at: Date): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(floatingLeases)
    .where(
      and(
        eq(floatingLeases.vendorId, license.vendorId),
        eq(floatingLeases.productId, license.productId),
        eq(floatingLeases.mode, license.mode),
        eq(floatingLeases.licenseId, license.id),
        isLive(at),
      ),
    );
  return row?.value ?? 0;
}

export async function noteLeaseDocument(tx: Tx, lease: Pick<LeaseRow, "vendorId" | "id">, jti: string) {
  await tx
    .update(floatingLeases)
    .set({ jti })
    .where(and(eq(floatingLeases.vendorId, lease.vendorId), eq(floatingLeases.id, lease.id)));
}

async function releaseWhere(tx: Tx, where: SQL | undefined, at: Date): Promise<LeaseRow[]> {
  return tx
    .update(floatingLeases)
    .set({ releasedAt: at })
    .where(and(where, isNull(floatingLeases.releasedAt), gt(floatingLeases.expiresAt, at)))
    .returning();
}

async function recordReleased(
  tx: Tx,
  actor: Actor,
  base: LeaseEventBase,
  input: { leases: readonly LeaseRow[]; via: LeaseVia },
) {
  for (const lease of input.leases) {
    await recordEvent(tx, actor, {
      action: "lease.released",
      ...base,
      data: {
        leaseId: lease.id,
        licenseId: lease.licenseId,
        activationId: lease.activationId,
        kind: lease.kind,
        via: input.via,
      },
    });
  }
}

export async function releaseLease(
  tx: Tx,
  actor: Actor,
  lease: Pick<LeaseRow, "vendorId" | "id">,
  input: { base: LeaseEventBase; via: LeaseVia },
): Promise<LeaseRow | null> {
  const [released] = await releaseWhere(
    tx,
    and(eq(floatingLeases.vendorId, lease.vendorId), eq(floatingLeases.id, lease.id)),
    input.base.at,
  );
  if (!released) {
    return null;
  }
  await recordReleased(tx, actor, input.base, { leases: [released], via: input.via });
  return released;
}

export async function releaseActivationLeases(
  tx: Tx,
  actor: Actor,
  activation: ActivationRef,
  input: { at: Date; baseOf: () => Promise<LeaseEventBase> },
) {
  const leases = await releaseWhere(
    tx,
    and(eq(floatingLeases.vendorId, activation.vendorId), eq(floatingLeases.activationId, activation.id)),
    input.at,
  );
  if (leases.length > 0) {
    await recordReleased(tx, actor, await input.baseOf(), { leases, via: "activation" });
  }
}

export async function releaseLicenseLeases(
  tx: Tx,
  actor: Actor,
  license: PoolRef & Pick<LicenseRow, "customerId" | "resellerId">,
  at: Date,
  via: LeaseVia = "plan_changed",
) {
  const leases = await releaseWhere(
    tx,
    and(eq(floatingLeases.vendorId, license.vendorId), eq(floatingLeases.licenseId, license.id)),
    at,
  );
  await recordReleased(tx, actor, leaseEventBase(license, at), { leases, via });
}

export async function releasePlanLeases(
  tx: Tx,
  actor: Actor,
  plan: Omit<PlanRef, "planId"> & { id: string },
  at: Date,
) {
  const rows = await tx
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, plan.vendorId),
        eq(licenses.productId, plan.productId),
        eq(licenses.mode, plan.mode),
        eq(licenses.planId, plan.id),
      ),
    );
  for (const license of rows) {
    await releaseLicenseLeases(tx, actor, license, at);
  }
}

function unfinished(at: Date) {
  return and(ne(licenses.status, "revoked"), or(isNull(licenses.contractEndsAt), gt(licenses.contractEndsAt, at)));
}

export async function unfinishedLicensesOfPlan(tx: Tx, plan: Omit<PlanRef, "planId"> & { id: string }, at: Date) {
  const [row] = await tx
    .select({ value: count() })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, plan.vendorId),
        eq(licenses.productId, plan.productId),
        eq(licenses.mode, plan.mode),
        eq(licenses.planId, plan.id),
        unfinished(at),
      ),
    );
  return row?.value ?? 0;
}

export async function floatingLicensesUsed(db: Db | Tx, vendorId: string, at: Date): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(licenses)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, licenses.vendorId),
        eq(plans.productId, licenses.productId),
        eq(plans.mode, licenses.mode),
        eq(plans.id, licenses.planId),
      ),
    )
    .where(and(eq(licenses.vendorId, vendorId), eq(plans.licensingModel, "floating"), unfinished(at)));
  return row?.value ?? 0;
}

export async function assertFloatingEnabled(deps: Deps, tx: Tx, vendorId: string) {
  await assertCapabilityEnabled({ ...deps, db: tx }, "licenses.floating", vendorId);
}

export async function assertFloatingFits(
  deps: Deps,
  tx: Tx,
  input: { vendorId: string; adding: number; actor: Actor },
) {
  const gate = { ...deps, db: tx };
  await assertFloatingEnabled(deps, tx, input.vendorId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`floating.licenses:${input.vendorId}`}))`);
  const limit = await capabilityLimit(gate, "floating.licenses", input.vendorId);
  if (limit === null) {
    return;
  }
  const used = await floatingLicensesUsed(tx, input.vendorId, deps.now());
  if (used + input.adding > limit) {
    throw await limitReachedInTransaction(
      gate,
      { vendorId: input.vendorId, limitKey: "floating.licenses", used, actor: input.actor },
      limit,
    );
  }
}

export async function canSellFloating(deps: Deps, vendorId: string): Promise<boolean> {
  if ((await capabilityStatus(deps, "licenses.floating", vendorId)) !== "enabled") {
    return false;
  }
  const limit = await capabilityLimit(deps, "floating.licenses", vendorId);
  return limit === null || (await floatingLicensesUsed(deps.db, vendorId, deps.now())) < limit;
}

export function planNotPurchasable() {
  return new AppError("plan_not_purchasable", defineMessage("this plan can not be bought right now"));
}

export async function assertFloatingSale(
  deps: Deps,
  input: { vendorId: string; planId: string; currentPlanId?: string | null | undefined },
) {
  const [plan] = await deps.db
    .select({ id: plans.id })
    .from(plans)
    .where(and(eq(plans.vendorId, input.vendorId), eq(plans.id, input.planId), eq(plans.licensingModel, "floating")));
  if (plan && plan.id !== input.currentPlanId && !(await canSellFloating(deps, input.vendorId))) {
    throw planNotPurchasable();
  }
}

export async function floatingPlanIds(db: Db | Tx, scope: { vendorId: string; productId: string; mode: string }) {
  const rows = await db
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        eq(plans.licensingModel, "floating"),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}
