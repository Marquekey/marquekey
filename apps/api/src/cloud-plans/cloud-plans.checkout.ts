import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { eq } from "drizzle-orm";
import { isMoving, isSuspended, vendorSuspended } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { countActiveLicenses } from "./cloud-plans.active.ts";
import { type LiveLicensesBlock, newLiveLicensesBlockOf } from "./cloud-plans.limits.ts";

type CheckoutDeps = Pick<Deps, "db" | "now">;
type SaleScope = { vendorId: string; mode: string };

function checkoutUnavailable() {
  return new AppError("checkout_unavailable", defineMessage("buying is not available right now"));
}

async function checkoutBlockOf(deps: CheckoutDeps, scope: SaleScope): Promise<AppError | null> {
  if (await isSuspended(deps.db, scope.vendorId)) {
    return vendorSuspended();
  }
  const [found] = await deps.db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, scope.vendorId));
  if (found?.status === "deleting" || (await isMoving(deps.db, scope.vendorId))) {
    return checkoutUnavailable();
  }
  return null;
}

async function newSaleBlockOf(deps: CheckoutDeps, scope: SaleScope): Promise<LiveLicensesBlock | null> {
  if (scope.mode !== "live") {
    return null;
  }
  return newLiveLicensesBlockOf(deps.db, scope.vendorId, deps.now());
}

export async function assertCheckoutAllowed(deps: CheckoutDeps, scope: SaleScope): Promise<void> {
  const block = await checkoutBlockOf(deps, scope);
  if (block !== null) {
    throw block;
  }
}

export async function isNewSaleAllowed(deps: CheckoutDeps, scope: SaleScope): Promise<boolean> {
  return (await checkoutBlockOf(deps, scope)) === null && (await newSaleBlockOf(deps, scope)) === null;
}

export async function assertNewSaleAllowed(deps: CheckoutDeps, scope: SaleScope): Promise<void> {
  await assertCheckoutAllowed(deps, scope);
  const block = await newSaleBlockOf(deps, scope);
  if (block === null) {
    return;
  }
  const now = deps.now();
  const active = await countActiveLicenses(deps.db, scope.vendorId, now);
  const [vendor] = await deps.db.select({ name: vendors.name }).from(vendors).where(eq(vendors.id, scope.vendorId));
  await deps.db.transaction((tx) =>
    emitNotice(tx, {
      type: "vendor.plan_usage",
      vendorId: scope.vendorId,
      resellerId: null,
      mode: "live",
      severity: "critical",
      subject: { type: "vendor", ref: scope.vendorId, name: vendor?.name ?? scope.vendorId },
      dedupeKey: `vendor.plan_usage:sale_blocked:${now.toISOString().slice(0, 10)}`,
      data: {
        percent: 100,
        activeLicenses: active.total,
        limit: block.maxActiveLicenses,
        graceEndsAt: block.blockedAt.toISOString(),
      },
      at: now,
    }),
  );
  throw checkoutUnavailable();
}
