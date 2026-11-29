import type { Tx } from "@marquekey/db";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { resellers } from "@marquekey/db/resellers";
import { subscriptions } from "@marquekey/db/subscriptions";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { suspendResellerByPayment } from "../enterprise/resellers/resellers.service.ts";
import type { Deps } from "../infra/context.ts";
import type { StripeCharge, StripeClient, StripeDispute, StripeEventPayload } from "../infra/stripe.ts";
import { commercialTermsOf, licenseCommercialOf } from "../license-commercial/license-commercial.service.ts";
import { changeStoreTerms, lockStoreLicense, suspendForPayment } from "../licenses/licenses.store.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import type { ConnectionRow } from "../stripe-connections/stripe-connections.service.ts";
import { sellerOf } from "../subscriptions/subscriptions.service.ts";
import { recordUsageInvoiceProblem } from "../usage/usage.anomalies.ts";
import { endSupport } from "./stripe-events.changes.ts";
import { usagePeriodOf } from "./stripe-events.facts.ts";
import {
  type EventResult,
  isRetryable,
  lockOrder,
  type OrderRow,
  SYSTEM,
  termsOf,
} from "./stripe-events.fulfillment.ts";

export const CHARGE_EVENTS = new Set(["charge.refunded", "charge.dispute.created", "charge.dispute.closed"]);

const SUBSCRIPTION_KINDS = new Set(["subscription", "change"]);
const PERPETUAL_KINDS = new Set(["perpetual"]);

export interface ChargeRead {
  type: string;
  charge: StripeCharge;
  dispute: StripeDispute | null;
  stripeSubscriptionId: string | null;
  orderIdHint: string | null;
  usage: { periodId: string; invoiceId: string } | null;
}

export class OrderNotReady extends Error {
  constructor(orderId: string) {
    super(`order ${orderId} is still waiting for its checkout; Stripe retries this event`);
  }
}

async function hintSourceOf(
  client: StripeClient,
  stripeSubscriptionId: string | null,
  paymentIntentId: string | null,
): Promise<{ metadata: Record<string, string> } | null> {
  if (stripeSubscriptionId !== null) {
    return client.retrieveSubscription(stripeSubscriptionId);
  }
  return paymentIntentId ? client.retrievePaymentIntent(paymentIntentId) : null;
}

export async function readChargeEvent(client: StripeClient, event: StripeEventPayload): Promise<ChargeRead> {
  const objectId = event.data.object.id ?? "";
  const dispute = event.type === "charge.refunded" ? null : await client.retrieveDispute(objectId);
  const charge = await client.retrieveCharge(dispute?.charge ?? objectId);
  const invoiceId = charge.payment_intent ? await client.invoiceOfPaymentIntent(charge.payment_intent) : null;
  const invoice = invoiceId ? await client.retrieveInvoice(invoiceId) : null;
  const stripeSubscriptionId = invoice?.parent?.subscription_details?.subscription ?? null;
  const hintSource = await hintSourceOf(client, stripeSubscriptionId, charge.payment_intent);
  const usagePeriodId = invoice === null ? null : usagePeriodOf(invoice);
  return {
    type: event.type,
    charge,
    dispute,
    stripeSubscriptionId,
    orderIdHint: hintSource?.metadata.orderId ?? null,
    usage: invoice === null || usagePeriodId === null ? null : { periodId: usagePeriodId, invoiceId: invoice.id },
  };
}

export async function liveSubscriptionKind(
  db: Deps["db"],
  connection: ConnectionRow,
  stripeSubscriptionId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ status: subscriptions.status, kind: subscriptions.kind })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, connection.vendorId),
        eq(subscriptions.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
        eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId),
      ),
    );
  if (row !== undefined) {
    return row.status === "canceled" || row.status === "incomplete_expired" ? null : row.kind;
  }
  const [held] = await db
    .select({ kind: orders.kind, status: orders.status, mismatchReason: orders.mismatchReason })
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, connection.vendorId),
        eq(orders.mode, connection.mode),
        eq(orders.stripeConnectionId, connection.id),
        eq(orders.stripeSubscriptionId, stripeSubscriptionId),
      ),
    )
    .limit(1);
  return held !== undefined && isRetryable(held) ? held.kind : null;
}

export function isSubscriptionEnding(read: ChargeRead, kind: string | null): boolean {
  if (kind === null) {
    return false;
  }
  const isSupportRefund = kind === "support" && read.type === "charge.refunded" && read.charge.refunded;
  return read.type === "charge.dispute.created" || isSupportRefund;
}

interface Target {
  order: OrderRow | null;
  subscription: typeof subscriptions.$inferSelect | null;
  licenseId: string | null;
  kind: string;
}

function kindOf(order: OrderRow | null, subscription: Target["subscription"], read: ChargeRead): string {
  if (subscription?.kind === "reseller" || subscription?.kind === "support") {
    return subscription.kind;
  }
  if (order?.kind === "payment_link") {
    if (termsOf(order).duplicate !== undefined) {
      return "duplicate";
    }
    return read.stripeSubscriptionId === null ? "perpetual" : "subscription";
  }
  return order?.kind ?? "subscription";
}

async function targetOf(tx: Tx, connection: ConnectionRow, read: ChargeRead): Promise<Target | null> {
  const scope = { vendorId: connection.vendorId, mode: connection.mode };
  const paymentIntentId = read.charge.payment_intent;
  const [subscription] =
    read.stripeSubscriptionId === null
      ? []
      : await tx
          .select()
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.vendorId, connection.vendorId),
              eq(subscriptions.mode, connection.mode),
              eq(subscriptions.stripeConnectionId, connection.id),
              eq(subscriptions.stripeSubscriptionId, read.stripeSubscriptionId),
            ),
          );
  const byPayment = paymentIntentId ? await lockOrder(tx, scope, { paymentIntentId }, connection.id) : null;
  const bySubscription =
    byPayment ??
    (read.stripeSubscriptionId === null
      ? null
      : await lockOrder(tx, scope, { stripeSubscriptionId: read.stripeSubscriptionId }, connection.id));
  const order =
    bySubscription ?? (read.orderIdHint ? await lockOrder(tx, scope, { id: read.orderIdHint }, connection.id) : null);
  if (order?.status === "pending") {
    throw new OrderNotReady(order.id);
  }
  if (!order && !subscription) {
    return null;
  }
  return {
    order,
    subscription: subscription ?? null,
    licenseId: subscription?.licenseId ?? order?.licenseId ?? null,
    kind: kindOf(order, subscription ?? null, read),
  };
}

async function refundOrder(tx: Tx, order: OrderRow, read: ChargeRead, at: Date) {
  const isFirstCharge = order.stripePaymentIntentId === read.charge.payment_intent || order.licenseId === null;
  if (!read.charge.refunded || !isFirstCharge || order.status === "refunded") {
    return;
  }
  await tx
    .update(orders)
    .set({ status: "refunded", mismatchReason: null, updatedAt: at })
    .where(eq(orders.id, order.id));
}

async function markDisputed(tx: Tx, order: OrderRow, at: Date) {
  const terms = termsOf(order);
  if (!terms.payment?.charge || terms.payment.charge.disputed) {
    return;
  }
  await tx
    .update(orders)
    .set({
      terms: {
        ...terms,
        payment: { ...terms.payment, charge: { ...terms.payment.charge, disputed: true } },
      } as unknown as Record<string, unknown>,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
}

async function suspendLicense(tx: Tx, target: Target, reason: "refund" | "dispute", read: ChargeRead, at: Date) {
  const base = target.order ?? target.subscription;
  if (!base || target.licenseId === null) {
    return false;
  }
  const scope = { vendorId: base.vendorId, productId: base.productId, mode: base.mode, resellerId: base.resellerId };
  const license = await lockStoreLicense(tx, scope, target.licenseId);
  if (!license) {
    return false;
  }
  await suspendForPayment(tx, license, reason, at, { chargeId: read.charge.id });
  const after = await lockStoreLicense(tx, scope, target.licenseId);
  return after?.status === "suspended";
}

function reportedSeller(target: Target): string | null {
  return target.subscription ? sellerOf(target.subscription) : (target.order?.resellerId ?? null);
}

async function suspendDisputedReseller(tx: Tx, target: Target, at: Date): Promise<boolean> {
  const base = target.order ?? target.subscription;
  const resellerId = target.subscription?.resellerId ?? target.order?.soldResellerId;
  if (!isApplied(target) || !base || !resellerId) {
    return false;
  }
  const [reseller] = await tx
    .select()
    .from(resellers)
    .where(and(eq(resellers.vendorId, base.vendorId), eq(resellers.id, resellerId)))
    .for("update");
  return reseller ? suspendResellerByPayment(tx, reseller, at, "dispute") : false;
}

type Outcome = "recorded" | "suspended" | "order_refunded" | "reverted" | "support_ended";

function scopeOf(target: Target) {
  const base = target.order ?? target.subscription;
  return base
    ? { vendorId: base.vendorId, productId: base.productId, mode: base.mode, resellerId: base.resellerId }
    : null;
}

async function revertExtension(tx: Tx, target: Target, read: ChargeRead, at: Date): Promise<boolean> {
  const order = target.order;
  const scope = scopeOf(target);
  const extension = order ? termsOf(order).extension : undefined;
  if (!order || !scope || !extension?.appliedAt || extension.revertedAt || order.licenseId === null) {
    return false;
  }
  const license = await lockStoreLicense(tx, scope, order.licenseId);
  if (!license || license.status === "revoked") {
    return false;
  }
  const [plan] = await tx
    .select({ maxActivations: plans.maxActivations })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, license.vendorId),
        eq(plans.productId, license.productId),
        eq(plans.mode, license.mode),
        eq(plans.id, license.planId),
      ),
    );
  const overrides = await overridesFor(tx, license);
  const current = commercialTermsOf(await licenseCommercialOf(tx, license, "update"));
  const instances =
    (overrides.maxActivations ?? plan?.maxActivations ?? extension.to.instances) -
    (extension.to.instances - extension.from.instances);
  const limits: Record<string, number> = {};
  for (const [key, units] of Object.entries(current.addons.limit ?? {})) {
    const left = units - ((extension.to.limits[key] ?? 0) - (extension.from.limits[key] ?? 0));
    if (left > 0) {
      limits[key] = left;
    }
  }
  await changeStoreTerms(
    tx,
    scope,
    license.id,
    {
      planId: license.planId,
      featuresAdd: overrides.featuresAdd,
      maxActivations: Math.max(1, instances),
      scheduledMaxActivations: license.scheduledMaxActivations,
      commercial: {
        ...current,
        priceAmount: Math.max(0, (current.priceAmount ?? 0) - order.amount),
        addons: { ...current.addons, limit: limits },
      },
    },
    at,
    { orderId: order.id, chargeId: read.charge.id, reason: read.type },
  );
  await tx
    .update(orders)
    .set({
      terms: { ...termsOf(order), extension: { ...extension, revertedAt: at.toISOString() } } as unknown as Record<
        string,
        unknown
      >,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
  return true;
}

async function report(
  tx: Tx,
  connection: ConnectionRow,
  target: Target,
  read: ChargeRead,
  details: { at: Date; outcome: Outcome; isSuspended: boolean },
) {
  const base = target.order ?? target.subscription;
  const event = {
    vendorId: connection.vendorId,
    productId: base?.productId ?? null,
    mode: connection.mode,
    licenseId: target.licenseId,
    customerId: target.order?.customerId ?? null,
    resellerId: reportedSeller(target),
    at: details.at,
  };
  const charge = read.charge;
  const subject = { type: "charge", ref: charge.id, name: charge.id };
  const mode = modeOf(connection.mode);
  if (read.type === "charge.refunded") {
    await recordEvent(tx, SYSTEM, {
      action: "payment.refunded",
      ...event,
      data: {
        chargeId: charge.id,
        orderId: target.order?.id ?? null,
        amount: charge.amount,
        amountRefunded: charge.amount_refunded,
        isFull: charge.refunded,
      },
    });
    await emitNotice(tx, {
      type: "payment.refunded",
      vendorId: connection.vendorId,
      resellerId: event.resellerId,
      mode,
      subject,
      data: {
        chargeId: charge.id,
        licenseId: target.licenseId,
        amount: charge.amount,
        amountRefunded: charge.amount_refunded,
        outcome: details.outcome,
      },
      dedupeKey: `payment.refunded:${charge.id}:${charge.amount_refunded}`,
      at: details.at,
    });
    return;
  }
  if (read.type === "charge.dispute.created") {
    await recordEvent(tx, SYSTEM, {
      action: "payment.disputed",
      ...event,
      data: {
        chargeId: charge.id,
        disputeId: read.dispute?.id ?? null,
        orderId: target.order?.id ?? null,
        reason: read.dispute?.reason ?? null,
      },
    });
    await emitNotice(tx, {
      type: "payment.disputed",
      vendorId: connection.vendorId,
      resellerId: event.resellerId,
      mode,
      subject,
      data: {
        chargeId: charge.id,
        licenseId: target.licenseId,
        reason: read.dispute?.reason ?? null,
        isSuspended: details.isSuspended,
      },
      dedupeKey: `payment.disputed:${read.dispute?.id ?? charge.id}`,
      at: details.at,
    });
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "payment.dispute_closed",
    ...event,
    data: {
      chargeId: charge.id,
      disputeId: read.dispute?.id ?? null,
      status: read.dispute?.status ?? null,
    },
  });
}

function isApplied(target: Target): boolean {
  return target.subscription !== null || (target.order !== null && termsOf(target.order).appliedAt !== undefined);
}

async function applyUsageChargeEvent(
  deps: Deps,
  tx: Tx,
  connection: ConnectionRow,
  read: ChargeRead & { usage: { periodId: string; invoiceId: string } },
): Promise<EventResult> {
  if (read.type !== "charge.refunded" && read.type !== "charge.dispute.created") {
    return "ignored";
  }
  const isRefund = read.type === "charge.refunded";
  const isKnown = await recordUsageInvoiceProblem(tx, connection, {
    periodId: read.usage.periodId,
    invoiceId: read.usage.invoiceId,
    problem: isRefund ? "refunded" : "disputed",
    ref: isRefund ? `${read.charge.id}:${read.charge.amount_refunded}` : (read.dispute?.id ?? read.charge.id),
    now: deps.now(),
  });
  return isKnown ? "applied" : "ignored";
}

export async function applyChargeEvent(
  deps: Deps,
  tx: Tx,
  connection: ConnectionRow,
  read: ChargeRead,
): Promise<EventResult> {
  if (read.usage) {
    return applyUsageChargeEvent(deps, tx, connection, { ...read, usage: read.usage });
  }
  const target = await targetOf(tx, connection, read);
  if (!target) {
    return "ignored";
  }
  const at = deps.now();
  const isSubscription = SUBSCRIPTION_KINDS.has(target.kind);
  const isPerpetual = PERPETUAL_KINDS.has(target.kind);
  let outcome: Outcome = "recorded";
  let isSuspended = false;
  if (read.type === "charge.refunded" && target.order) {
    await refundOrder(tx, target.order, read, at);
  }
  const isReversal =
    isApplied(target) &&
    ((read.type === "charge.refunded" && read.charge.refunded) || read.type === "charge.dispute.created");
  if (isReversal && target.kind === "perpetual_extension" && (await revertExtension(tx, target, read, at))) {
    outcome = "reverted";
  }
  const scope = scopeOf(target);
  const isSupportEnded =
    isReversal &&
    target.kind === "support" &&
    scope !== null &&
    (await endSupport(tx, scope, target.licenseId, at, { chargeId: read.charge.id, reason: read.type }));
  if (isSupportEnded) {
    outcome = "support_ended";
  }
  if (isReversal && read.type === "charge.refunded" && isPerpetual) {
    isSuspended = await suspendLicense(tx, target, "refund", read, at);
    outcome = isSuspended ? "suspended" : "order_refunded";
  }
  const isDispute = read.type === "charge.dispute.created";
  const isDisputed = isDispute && (isSubscription || isPerpetual);
  if (isDispute && target.order && !isApplied(target)) {
    await markDisputed(tx, target.order, at);
  }
  if (isReversal && isDisputed) {
    isSuspended = await suspendLicense(tx, target, "dispute", read, at);
  }
  if (isDispute && target.kind === "reseller") {
    isSuspended = await suspendDisputedReseller(tx, target, at);
  }
  await report(tx, connection, target, read, { at, outcome, isSuspended });
  return "applied";
}
