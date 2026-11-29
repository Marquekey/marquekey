import type { Tx } from "@marquekey/db";
import { orders } from "@marquekey/db/orders";
import type { subscriptions } from "@marquekey/db/subscriptions";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor } from "../infra/context.ts";
import {
  baseSupportLevel,
  commercialTermsOf,
  licenseCommercialOf,
} from "../license-commercial/license-commercial.service.ts";
import {
  changeStoreCommercial,
  changeStoreTerms,
  lockStoreLicense,
  type StoreLicenseScope,
  scheduleStoreMaxActivations,
} from "../licenses/licenses.store.ts";
import type { ChangeOrderTerms } from "../orders/orders.checkout.ts";
import { type OrderRow, SYSTEM } from "./stripe-events.fulfillment.ts";

type SubscriptionRow = typeof subscriptions.$inferSelect;

const UNSETTLED = ["pending", "failed", "expired"] as const;

function changeOf(order: OrderRow): ChangeOrderTerms {
  return order.terms as unknown as ChangeOrderTerms;
}

function scopeOf(row: Pick<OrderRow, "vendorId" | "productId" | "mode" | "resellerId">): StoreLicenseScope {
  return { vendorId: row.vendorId, productId: row.productId, mode: row.mode, resellerId: row.resellerId };
}

async function applyChange(tx: Tx, order: OrderRow, at: Date) {
  const terms = changeOf(order);
  const change = terms.change;
  const scope = scopeOf(order);
  const license = order.licenseId === null ? null : await lockStoreLicense(tx, scope, order.licenseId);
  if (license && license.status !== "revoked") {
    const current = commercialTermsOf(await licenseCommercialOf(tx, license, "update"));
    const extra = { orderId: order.id };
    if (change.subscriptionKind === "support") {
      await changeStoreCommercial(
        tx,
        license,
        { ...current, supportLevel: change.supportLevel, supportAmount: change.supportAmount },
        at,
        extra,
      );
    } else {
      await changeStoreTerms(
        tx,
        scope,
        license.id,
        {
          planId: change.planId,
          featuresAdd: change.featuresAdd,
          maxActivations: change.instances,
          scheduledMaxActivations: null,
          commercial: {
            ...current,
            storePlanId: change.storePlanId,
            interval: change.interval as typeof current.interval,
            priceAmount: change.priceAmount,
            supportLevel: change.supportLevel,
            supportAmount: change.supportAmount,
            addons: { ...current.addons, limit: change.limits },
          },
        },
        at,
        extra,
      );
    }
  }
  await tx
    .update(orders)
    .set({
      terms: { ...terms, change: { ...change, appliedAt: at.toISOString() } } as unknown as Record<string, unknown>,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
}

export async function settleChange(tx: Tx, orderId: string, actor: Actor, at: Date): Promise<OrderRow | null> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
  if (order?.kind !== "change" || order.status === "paid") {
    return order ?? null;
  }
  const [paid] = await tx
    .update(orders)
    .set({ status: "paid", mismatchReason: null, paidAt: at, updatedAt: at })
    .where(eq(orders.id, order.id))
    .returning();
  const settled = paid ?? order;
  await recordEvent(tx, actor, {
    action: "order.paid",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId: order.licenseId,
    resellerId: order.resellerId,
    at,
    data: { orderId: order.id, kind: order.kind, amount: order.amount, currency: order.currency, retried: false },
  });
  const change = changeOf(order).change;
  if (change.direction === "up") {
    await applyChange(tx, settled, at);
    return settled;
  }
  const license = order.licenseId === null ? null : await lockStoreLicense(tx, scopeOf(order), order.licenseId);
  const isFewer = change.subscriptionKind === "license" && change.instances < change.previousInstances;
  if (license && isFewer) {
    await scheduleStoreMaxActivations(tx, license, change.instances, at, { orderId: order.id });
  }
  return settled;
}

export async function confirmChange(tx: Tx, row: SubscriptionRow, orderId: string | undefined, at: Date) {
  if (orderId === undefined || row.licenseId === null) {
    return;
  }
  const [order] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, row.vendorId),
        eq(orders.productId, row.productId),
        eq(orders.mode, row.mode),
        eq(orders.licenseId, row.licenseId),
        eq(orders.stripeSubscriptionId, row.stripeSubscriptionId),
        eq(orders.kind, "change"),
        inArray(orders.status, [...UNSETTLED]),
        eq(orders.id, orderId),
      ),
    );
  if (order) {
    await settleChange(tx, order.id, SYSTEM, at);
  }
}

export async function applyDueChanges(tx: Tx, row: SubscriptionRow, at: Date) {
  if (row.licenseId === null) {
    return;
  }
  const due = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, row.vendorId),
        eq(orders.productId, row.productId),
        eq(orders.mode, row.mode),
        eq(orders.licenseId, row.licenseId),
        eq(orders.stripeSubscriptionId, row.stripeSubscriptionId),
        eq(orders.kind, "change"),
        eq(orders.status, "paid"),
        isNotNull(orders.effectiveAt),
        lte(orders.effectiveAt, at),
      ),
    )
    .orderBy(asc(orders.effectiveAt), asc(orders.id))
    .for("update");
  for (const order of due.filter((candidate) => changeOf(candidate).change.appliedAt === undefined)) {
    await applyChange(tx, order, at);
  }
}

export async function endSupport(
  tx: Tx,
  scope: StoreLicenseScope,
  licenseId: string | null,
  at: Date,
  extra: Record<string, unknown>,
): Promise<boolean> {
  const license = licenseId === null ? null : await lockStoreLicense(tx, scope, licenseId);
  if (license?.term !== "perpetual") {
    return false;
  }
  const current = commercialTermsOf(await licenseCommercialOf(tx, license, "update"));
  await changeStoreCommercial(
    tx,
    license,
    { ...current, supportLevel: await baseSupportLevel(tx, scope), supportAmount: 0 },
    at,
    extra,
  );
  return true;
}

export async function scheduledChangesOf(
  db: Pick<Tx, "select">,
  scope: { vendorId: string; mode: string },
  licenses: readonly { productId: string; id: string }[],
): Promise<Map<string, OrderRow>> {
  if (licenses.length === 0) {
    return new Map();
  }
  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, scope.vendorId),
        inArray(orders.productId, [...new Set(licenses.map((license) => license.productId))]),
        eq(orders.mode, scope.mode),
        inArray(
          orders.licenseId,
          licenses.map((license) => license.id),
        ),
        eq(orders.kind, "change"),
        eq(orders.status, "paid"),
        isNotNull(orders.effectiveAt),
      ),
    );
  const scheduled = new Map<string, OrderRow>();
  for (const order of rows) {
    if (order.licenseId !== null && changeOf(order).change.appliedAt === undefined && !scheduled.has(order.licenseId)) {
      scheduled.set(order.licenseId, order);
    }
  }
  return scheduled;
}

export async function scheduledChangeOf(db: Pick<Tx, "select">, scope: StoreLicenseScope, licenseId: string) {
  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, scope.vendorId),
        eq(orders.productId, scope.productId),
        eq(orders.mode, scope.mode),
        eq(orders.licenseId, licenseId),
        eq(orders.kind, "change"),
        eq(orders.status, "paid"),
        isNotNull(orders.effectiveAt),
      ),
    );
  return rows.find((order) => changeOf(order).change.appliedAt === undefined) ?? null;
}
