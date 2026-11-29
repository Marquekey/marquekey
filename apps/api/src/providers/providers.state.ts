import { orders } from "@marquekey/db/orders";
import { type ProviderEventResult, paymentProviders } from "@marquekey/db/providers";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { placeRules, placesTaken } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { AppError, failureOf } from "../infra/errors.ts";
import type { ProviderSubscriptionState } from "../infra/providers.ts";
import {
  changeStoreTerms,
  lockStoreLicense,
  renewStoreLicense,
  suspendForPayment,
} from "../licenses/licenses.store.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { renewalMarginDays } from "../prices/prices.scope.ts";
import { lockOrderOfPurchase } from "../provider-purchases/provider-purchases.service.ts";
import {
  type Applied,
  applied,
  awaitsTokenPayment,
  commercialOf,
  issuePurchase,
  mappingOf,
  markMismatch,
  type OrderRow,
  orderState,
  type ProviderOrderState,
  type PurchaseContext,
  paymentOf,
  reasonOf,
  SYSTEM,
  saveSubscription,
  scopeOfOrder,
} from "./providers.orders.ts";

type LicenseRow = NonNullable<Awaited<ReturnType<typeof lockStoreLicense>>>;
type RefundOutcome = "recorded" | "suspended" | "order_refunded" | "reverted";

const PAID_STATUSES = new Set<ProviderSubscriptionState["status"]>(["active", "trialing"]);

async function renew(ctx: PurchaseContext, order: OrderRow, license: LicenseRow, state: ProviderSubscriptionState) {
  if (license.status === "revoked" || license.term !== "subscription") {
    return false;
  }
  if (!PAID_STATUSES.has(state.status) || state.periodEnd === null) {
    return false;
  }
  const previous = license.paidThroughAt;
  const paidThroughAt = previous !== null && previous > state.periodEnd ? previous : state.periodEnd;
  const margin = state.status === "trialing" ? 0 : await renewalMarginDays(ctx.tx, order);
  await renewStoreLicense(
    ctx.tx,
    license,
    { paidThroughAt, contractEndsAt: addDays(paidThroughAt, margin) },
    ctx.deps.now(),
    { providerId: ctx.provider.id, purchaseRef: ctx.purchaseRef },
  );
  return previous !== null && state.periodEnd > previous;
}

async function changeTerms(ctx: PurchaseContext, order: OrderRow, license: LicenseRow, state: ProviderOrderState) {
  const { terms } = ctx;
  if (terms.externalRef === state.externalRef && terms.quantity === state.quantity) {
    return { state, outcome: null };
  }
  const mapping = await mappingOf(ctx, terms.externalRef);
  if (!mapping) {
    return { state, outcome: applied("unmapped") };
  }
  if (!mapping.enabled || mapping.productId !== order.productId) {
    return { state, outcome: await markMismatch(ctx, "mapping_disabled", order.productId) };
  }
  const wanted = mapping.instances * terms.quantity;
  const at = ctx.deps.now();
  try {
    await ctx.tx.transaction(async (savepoint) => {
      const rules = await placeRules(savepoint, license);
      const overrides = await overridesFor(savepoint, license);
      const taken = await placesTaken(savepoint, license, { instanceJkt: "", holdsPlace: rules.holdsPlace, now: at });
      const granted = overrides.maxActivations ?? rules.maxActivations;
      await changeStoreTerms(
        savepoint,
        scopeOfOrder(order),
        license.id,
        {
          planId: mapping.planId,
          featuresAdd: overrides.featuresAdd,
          maxActivations: wanted >= taken ? wanted : granted,
          scheduledMaxActivations: wanted >= taken ? null : wanted,
          commercial: await commercialOf({ ...ctx, tx: savepoint }, mapping),
        },
        at,
        { providerId: ctx.provider.id, purchaseRef: ctx.purchaseRef },
      );
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      throw error;
    }
    return { state, outcome: await markMismatch(ctx, reasonOf(error), order.productId) };
  }
  return {
    state: { ...state, mappingId: mapping.id, externalRef: terms.externalRef, quantity: terms.quantity },
    outcome: applied("applied", { isChanged: true }),
  };
}

type Reverted = "reverted" | "absent" | Applied;

async function revert(
  ctx: PurchaseContext,
  order: OrderRow,
  license: LicenseRow,
  state: ProviderOrderState,
): Promise<Reverted> {
  const previous = state.previous;
  if (previous === null || license.status === "revoked") {
    return "absent";
  }
  try {
    await ctx.tx.transaction(async (savepoint) => {
      const overrides = await overridesFor(savepoint, license);
      await changeStoreTerms(
        savepoint,
        scopeOfOrder(order),
        license.id,
        {
          planId: previous.planId,
          featuresAdd: overrides.featuresAdd,
          maxActivations: previous.maxActivations,
          scheduledMaxActivations: license.scheduledMaxActivations,
          commercial: previous.commercial,
        },
        ctx.deps.now(),
        { providerId: ctx.provider.id, purchaseRef: ctx.purchaseRef, orderId: order.id },
      );
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      throw error;
    }
    return markMismatch(ctx, reasonOf(error), order.productId);
  }
  return "reverted";
}

async function suspend(ctx: PurchaseContext, order: OrderRow, license: LicenseRow, reason: "refund" | "dispute") {
  await suspendForPayment(ctx.tx, license, reason, ctx.deps.now(), {
    providerId: ctx.provider.id,
    purchaseRef: ctx.purchaseRef,
  });
  const after = await lockStoreLicense(ctx.tx, scopeOfOrder(order), license.id);
  return after?.status === "suspended";
}

function eventBase(ctx: PurchaseContext, order: OrderRow) {
  return {
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    licenseId: order.licenseId,
    customerId: order.customerId,
    resellerId: order.resellerId,
    at: ctx.deps.now(),
  };
}

async function reportRefund(ctx: PurchaseContext, order: OrderRow, outcome: RefundOutcome) {
  const { tx, terms, purchaseRef } = ctx;
  const base = eventBase(ctx, order);
  await recordEvent(tx, SYSTEM, {
    action: "payment.refunded",
    ...base,
    data: {
      chargeId: purchaseRef,
      orderId: order.id,
      providerId: ctx.provider.id,
      amount: terms.amount,
      amountRefunded: terms.refundedAmount,
      isFull: terms.isFullyRefunded,
    },
  });
  await emitNotice(tx, {
    type: "payment.refunded",
    vendorId: order.vendorId,
    resellerId: order.resellerId,
    mode: modeOf(order.mode),
    subject: { type: "charge", ref: purchaseRef, name: purchaseRef },
    data: {
      chargeId: purchaseRef,
      licenseId: order.licenseId,
      amount: terms.amount,
      amountRefunded: terms.refundedAmount,
      outcome,
    },
    dedupeKey: `payment.refunded:${ctx.provider.id}:${purchaseRef}:${terms.refundedAmount}`,
    at: base.at,
  });
}

async function reportDispute(ctx: PurchaseContext, order: OrderRow, isSuspended: boolean) {
  const { tx, purchaseRef } = ctx;
  const base = eventBase(ctx, order);
  await recordEvent(tx, SYSTEM, {
    action: "payment.disputed",
    ...base,
    data: { chargeId: purchaseRef, disputeId: null, orderId: order.id, reason: null, providerId: ctx.provider.id },
  });
  await emitNotice(tx, {
    type: "payment.disputed",
    vendorId: order.vendorId,
    resellerId: order.resellerId,
    mode: modeOf(order.mode),
    subject: { type: "charge", ref: purchaseRef, name: purchaseRef },
    data: { chargeId: purchaseRef, licenseId: order.licenseId, reason: null, isSuspended },
    dedupeKey: `payment.disputed:${ctx.provider.id}:${purchaseRef}`,
    at: base.at,
  });
}

interface Step {
  state: ProviderOrderState;
  isChanged: boolean;
  mismatch: Applied | null;
}

async function applyRefund(
  ctx: PurchaseContext,
  order: OrderRow,
  license: LicenseRow,
  state: ProviderOrderState,
): Promise<Step> {
  const { terms } = ctx;
  if (terms.refundedAmount <= state.refundedAmount) {
    return { state, isChanged: false, mismatch: null };
  }
  const isReverting = terms.isFullyRefunded && order.kind === "perpetual";
  const reverted = isReverting ? await revert(ctx, order, license, state) : "absent";
  if (typeof reverted !== "string") {
    return { state, isChanged: false, mismatch: reverted };
  }
  let outcome: RefundOutcome = "recorded";
  let next = state;
  if (terms.isFullyRefunded) {
    await ctx.tx.update(orders).set({ status: "refunded", updatedAt: ctx.deps.now() }).where(eq(orders.id, order.id));
    outcome = "order_refunded";
  }
  if (reverted === "reverted") {
    outcome = "reverted";
    next = { ...next, previous: null };
  } else if (isReverting && (await suspend(ctx, order, license, "refund"))) {
    outcome = "suspended";
  }
  await reportRefund(ctx, order, outcome);
  return { state: { ...next, refundedAmount: terms.refundedAmount }, isChanged: true, mismatch: null };
}

async function applyDispute(
  ctx: PurchaseContext,
  order: OrderRow,
  license: LicenseRow,
  state: ProviderOrderState,
): Promise<Step> {
  if (!ctx.terms.isDisputed || state.isDisputed) {
    return { state, isChanged: false, mismatch: null };
  }
  const reverted = await revert(ctx, order, license, state);
  if (typeof reverted !== "string") {
    return { state, isChanged: false, mismatch: reverted };
  }
  const isReverted = reverted === "reverted";
  const isSuspended = isReverted ? false : await suspend(ctx, order, license, "dispute");
  await reportDispute(ctx, order, isSuspended);
  return {
    state: { ...state, isDisputed: true, previous: isReverted ? null : state.previous },
    isChanged: true,
    mismatch: null,
  };
}

function cancelOfDispute(ctx: PurchaseContext): Applied["after"] {
  const subscription = ctx.terms.subscription;
  if (!ctx.terms.isDisputed || !subscription) {
    return null;
  }
  if (subscription.status === "canceled" || subscription.cancelAtPeriodEnd) {
    return null;
  }
  return () =>
    ctx.client.cancelSubscription(subscription.id).catch((error: unknown) => {
      ctx.deps.log("providers.dispute_cancel_failed", {
        providerId: ctx.provider.id,
        subscriptionId: subscription.id,
        ...failureOf(error),
      });
    });
}

async function syncOrder(ctx: PurchaseContext, order: OrderRow): Promise<Applied> {
  const { tx, terms } = ctx;
  const stored = orderState(order);
  if (new Date(stored.readAt) > ctx.readAt) {
    return applied("applied");
  }
  const license = order.licenseId === null ? null : await lockStoreLicense(tx, scopeOfOrder(order), order.licenseId);
  if (!license) {
    return applied("ignored");
  }
  const subscription = order.kind === "subscription" ? terms.subscription : null;
  if (subscription) {
    await saveSubscription(ctx, order, license.id, subscription);
  }
  const isRenewed = subscription ? await renew(ctx, order, license, subscription) : false;
  const live = subscription && subscription.status !== "canceled" ? subscription : null;
  const changed = live ? await changeTerms(ctx, order, license, stored) : { state: stored, outcome: null };
  const refund = await applyRefund(ctx, order, license, changed.state);
  const dispute = refund.mismatch
    ? { state: refund.state, isChanged: false, mismatch: null }
    : await applyDispute(ctx, order, license, refund.state);
  const state: ProviderOrderState = { ...dispute.state, readAt: ctx.readAt.toISOString() };
  await tx
    .update(orders)
    .set({ terms: { ...order.terms, provider: state }, updatedAt: ctx.deps.now() })
    .where(eq(orders.id, order.id));
  const result: ProviderEventResult =
    changed.outcome?.result ?? refund.mismatch?.result ?? dispute.mismatch?.result ?? "applied";
  return applied(result, {
    payment: isRenewed ? paymentOf(terms) : null,
    isChanged: isRenewed || changed.outcome?.isChanged === true || refund.isChanged || dispute.isChanged,
    after: cancelOfDispute(ctx),
  });
}

async function purgedBeforeOf(ctx: PurchaseContext) {
  const [row] = await ctx.tx
    .select({ purgedBefore: paymentProviders.purgedBefore })
    .from(paymentProviders)
    .where(eq(paymentProviders.id, ctx.provider.id));
  return row?.purgedBefore ?? null;
}

async function firstApply(ctx: PurchaseContext): Promise<Applied> {
  const { terms } = ctx;
  if (!terms.isPaid) {
    return applied("ignored");
  }
  const purgedBefore = await purgedBeforeOf(ctx);
  if (purgedBefore !== null && terms.purchasedAt < purgedBefore) {
    return applied("ignored");
  }
  const mapping = await mappingOf(ctx, terms.externalRef);
  if (!mapping) {
    return applied("unmapped");
  }
  if (mapping.purgedBefore !== null && terms.purchasedAt < mapping.purgedBefore) {
    return applied("ignored");
  }
  if (!mapping.enabled) {
    return markMismatch(ctx, "mapping_disabled", mapping.productId);
  }
  if (ctx.isTokenUnread && terms.token === undefined && (await awaitsTokenPayment(ctx, mapping.productId))) {
    return applied("pending_purchase");
  }
  const subscription = mapping.perpetual ? null : terms.subscription;
  if (!mapping.perpetual && subscription?.periodEnd == null) {
    return markMismatch(ctx, "missing_subscription", mapping.productId);
  }
  const issued = await issuePurchase(ctx, mapping);
  if (issued === null) {
    return settlePurchase(ctx);
  }
  if ("outcome" in issued) {
    return issued.outcome;
  }
  const order = issued.order;
  const license = await lockStoreLicense(ctx.tx, scopeOfOrder(order), order.licenseId as string);
  if (!license) {
    return applied("ignored");
  }
  const refund = await applyRefund(ctx, order, license, orderState(order));
  const dispute = refund.mismatch
    ? { state: refund.state, isChanged: false, mismatch: null }
    : await applyDispute(ctx, order, license, refund.state);
  await ctx.tx
    .update(orders)
    .set({ terms: { ...order.terms, provider: dispute.state }, updatedAt: ctx.deps.now() })
    .where(eq(orders.id, order.id));
  const result = refund.mismatch?.result ?? dispute.mismatch?.result ?? "applied";
  return applied(result, { payment: paymentOf(terms), isChanged: true, after: cancelOfDispute(ctx) });
}

export async function settlePurchase(ctx: PurchaseContext): Promise<Applied> {
  const order = await lockOrderOfPurchase(ctx.tx, ctx.provider, ctx.purchaseRef);
  return order ? syncOrder(ctx, order) : firstApply(ctx);
}
