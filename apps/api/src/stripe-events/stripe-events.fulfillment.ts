import type { Tx } from "@marquekey/db";
import { customers } from "@marquekey/db/customers";
import { orders } from "@marquekey/db/orders";
import { addons, storePlans } from "@marquekey/db/store-pricing";
import { storeCustomers } from "@marquekey/db/store-users";
import { stripeCustomers } from "@marquekey/db/stripe";
import { type SubscriptionKind, subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { formatMoney } from "@marquekey/platform/money";
import { addDays } from "@marquekey/platform/time";
import { and, eq, inArray } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { contactsOf } from "../customers/customers.service.ts";
import { licenseMailContext, sendCustomerMail } from "../emails/emails.customer.ts";
import { provisionSoldReseller } from "../enterprise/resellers/resellers.plans.ts";
import { suspendResellerByPayment } from "../enterprise/resellers/resellers.service.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import {
  type CommercialTerms,
  commercialTermsFor,
  commercialTermsOf,
  hasLiveSubscription,
  licenseCommercialOf,
} from "../license-commercial/license-commercial.service.ts";
import { emailLicenseKey } from "../licenses/licenses.keys.ts";
import {
  applyStoreTerms,
  assertContractKept,
  changeStoreCommercial,
  changeStoreTerms,
  issueStoreLicense,
  lockStoreLicense,
  type PaymentSuspension,
  type StoreLicenseScope,
  type StoreLicenseTerms,
} from "../licenses/licenses.store.ts";
import { requestStripeCancel } from "../licenses/licenses.stripe-cancel.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import type { OrderTerms } from "../orders/orders.checkout.ts";
import { linkLicenseTerms } from "../payment-links/payment-links.terms.ts";
import { renewalMarginDays } from "../prices/prices.scope.ts";
import { LIVE_SUBSCRIPTION_STATUSES, requestSync } from "../subscriptions/subscriptions.service.ts";
import { markTrialConverted } from "../trials/trials.service.ts";
import { followSubscriptionPeriod } from "../usage/usage.periods.ts";
import type { PaymentFacts } from "./stripe-events.facts.ts";

export type OrderRow = typeof orders.$inferSelect;
export type EventResult = "applied" | "ignored" | "mismatch" | "routed";

export const SYSTEM: Actor = { type: "system" };

const FINAL_MISMATCHES = new Set([
  "charge_mismatch",
  "missing_subscription",
  "live_subscription",
  "duplicate_payment",
  "link_canceled",
  "stripe_disconnected",
]);

export interface StoredTerms extends OrderTerms {
  payment?: PaymentFacts;
  duplicate?: { refundId: string | null };
  appliedAt?: string;
}

const CANCELED_MISMATCHES = new Set(["charge_mismatch", "live_subscription"]);

export interface Fulfilled {
  result: EventResult;
}

export function isRetryable(order: Pick<OrderRow, "status" | "mismatchReason">): boolean {
  return order.status === "mismatch" && order.mismatchReason !== null && !FINAL_MISMATCHES.has(order.mismatchReason);
}

export function termsOf(order: Pick<OrderRow, "terms">): StoredTerms {
  return order.terms as unknown as StoredTerms;
}

function reasonOf(error: AppError): string {
  return error.code === "marquekey_limit_reached" ? "limit_reached" : error.code;
}

type OrderKey = { id: string } | { paymentIntentId: string } | { stripeSubscriptionId: string };

function orderMatch(where: OrderKey) {
  if ("id" in where) {
    return eq(orders.id, where.id);
  }
  if ("paymentIntentId" in where) {
    return eq(orders.stripePaymentIntentId, where.paymentIntentId);
  }
  return eq(orders.stripeSubscriptionId, where.stripeSubscriptionId);
}

export async function lockOrder(
  tx: Tx,
  scope: { vendorId: string; mode: string },
  where: OrderKey,
  connectionId?: string,
): Promise<OrderRow | null> {
  const [row] = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, scope.vendorId),
        eq(orders.mode, scope.mode),
        connectionId === undefined ? undefined : eq(orders.stripeConnectionId, connectionId),
        orderMatch(where),
      ),
    )
    .limit(1)
    .for("update");
  return row ?? null;
}

async function stripeCustomerOf(tx: Tx, order: OrderRow): Promise<string | null> {
  if (order.stripeConnectionId === null) {
    return null;
  }
  const [row] = await tx
    .select({ id: stripeCustomers.stripeCustomerId })
    .from(stripeCustomers)
    .where(
      and(
        eq(stripeCustomers.vendorId, order.vendorId),
        eq(stripeCustomers.mode, order.mode),
        eq(stripeCustomers.stripeConnectionId, order.stripeConnectionId),
        eq(stripeCustomers.customerId, order.customerId),
      ),
    );
  return row?.id ?? null;
}

function chargedAmountOf(order: OrderRow): number {
  return order.amount + (termsOf(order).meterAmount ?? 0);
}

function paymentDifference(order: OrderRow, facts: PaymentFacts, stripeCustomerId: string | null): string | null {
  const wanted = termsOf(order).quote.kind === "perpetual" ? "payment" : "subscription";
  const checks: [boolean, string][] = [
    [order.stripeCheckoutSessionId === null || order.stripeCheckoutSessionId === facts.sessionId, "charge_mismatch"],
    [facts.mode === wanted, "charge_mismatch"],
    [facts.amount === chargedAmountOf(order), "charge_mismatch"],
    [facts.currency?.toLowerCase() === order.currency.toLowerCase(), "charge_mismatch"],
    [facts.customer === stripeCustomerId, "charge_mismatch"],
    [wanted === "payment" || facts.subscription !== null, "missing_subscription"],
  ];
  return checks.find(([isOk]) => !isOk)?.[1] ?? null;
}

async function featuresOf(tx: Tx, order: OrderRow, terms: StoredTerms): Promise<string[]> {
  const requested = terms.request.features;
  if (Array.isArray(requested)) {
    return requested.map(String);
  }
  if (order.storePlanId === null) {
    return [];
  }
  const [preset] = await tx
    .select({ features: storePlans.features })
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, order.vendorId),
        eq(storePlans.productId, order.productId),
        eq(storePlans.mode, order.mode),
        eq(storePlans.id, order.storePlanId),
      ),
    );
  return preset?.features ?? [];
}

async function addonUnits(tx: Tx, order: OrderRow, terms: StoredTerms): Promise<Record<string, number>> {
  const lines = (terms.request.addons ?? []) as { addonId: string; units: number }[];
  if (lines.length === 0) {
    return {};
  }
  const rows = await tx
    .select({ id: addons.id, limitKey: addons.limitKey })
    .from(addons)
    .where(
      and(
        eq(addons.vendorId, order.vendorId),
        eq(addons.productId, order.productId),
        eq(addons.mode, order.mode),
        inArray(
          addons.id,
          lines.map((line) => line.addonId),
        ),
      ),
    );
  const units: Record<string, number> = {};
  for (const line of lines) {
    const key = rows.find((row) => row.id === line.addonId)?.limitKey;
    if (key) {
      units[key] = (units[key] ?? 0) + line.units;
    }
  }
  return units;
}

function suspensionOf(facts: PaymentFacts, isPerpetual: boolean): PaymentSuspension | null {
  if (facts.charge?.disputed) {
    return "dispute";
  }
  return isPerpetual && facts.charge?.refunded ? "refund" : null;
}

async function licenseTerms(tx: Tx, order: OrderRow, facts: PaymentFacts, at: Date): Promise<StoreLicenseTerms> {
  const terms = termsOf(order);
  const quote = terms.quote;
  const isPerpetual = quote.kind === "perpetual";
  const scope = { vendorId: order.vendorId, productId: order.productId, mode: order.mode };
  const paidThroughAt = !isPerpetual && facts.paidThroughAt !== null ? new Date(facts.paidThroughAt) : null;
  if (order.kind === "payment_link") {
    return linkLicenseTerms(tx, order, {
      at,
      paidThroughAt,
      marginDays: () => renewalMarginDays(tx, scope),
      suspension: suspensionOf(facts, isPerpetual),
    });
  }
  const commercial: CommercialTerms = await commercialTermsFor(
    tx,
    scope,
    { channel: "store", storePlanId: order.storePlanId },
    {
      supportLevel: quote.kind === "subscription" ? (quote.supportLevel ?? undefined) : undefined,
      priceAmount: quote.kind === "subscription" ? order.amount - quote.supportAmount : order.amount,
      currency: order.currency,
      interval: quote.kind === "subscription" ? quote.interval : null,
      supportAmount: quote.kind === "subscription" ? quote.supportAmount : 0,
      addons: { limit: await addonUnits(tx, order, terms) },
    },
  );
  return {
    planId: terms.planId,
    term: isPerpetual ? "perpetual" : "subscription",
    featuresAdd: await featuresOf(tx, order, terms),
    maxActivations: Number(terms.request.instances),
    paidThroughAt,
    contractEndsAt: paidThroughAt === null ? null : addDays(paidThroughAt, await renewalMarginDays(tx, scope)),
    suspension: suspensionOf(facts, isPerpetual),
    commercial,
  };
}

export async function markMismatch(
  tx: Tx,
  order: OrderRow,
  reason: string,
  facts: PaymentFacts | null,
  at: Date,
): Promise<Fulfilled> {
  const [customer] = await tx
    .select({ name: customers.name })
    .from(customers)
    .where(
      and(eq(customers.vendorId, order.vendorId), eq(customers.mode, order.mode), eq(customers.id, order.customerId)),
    );
  if (!customer) {
    throw new AppError("not_found", defineMessage("the customer of the order was not found"));
  }
  await tx
    .update(orders)
    .set({
      status: "mismatch",
      mismatchReason: reason,
      paidAt: facts === null ? order.paidAt : (order.paidAt ?? at),
      stripePaymentIntentId: facts === null ? order.stripePaymentIntentId : facts.paymentIntentId,
      stripeSubscriptionId: facts === null ? order.stripeSubscriptionId : (facts.subscription?.id ?? null),
      terms: (facts === null ? order.terms : { ...termsOf(order), payment: facts }) as unknown as Record<
        string,
        unknown
      >,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
  const isRetryableReason = !FINAL_MISMATCHES.has(reason);
  const leftover = CANCELED_MISMATCHES.has(reason) ? (facts?.subscription ?? null) : null;
  const connectionId = order.stripeConnectionId;
  const isSubscriptionCanceled = leftover !== null && leftover.status !== "canceled" && connectionId !== null;
  if (isSubscriptionCanceled) {
    await requestStripeCancel(
      tx,
      SYSTEM,
      {
        vendorId: order.vendorId,
        productId: order.productId,
        mode: order.mode,
        stripeConnectionId: connectionId,
        stripeSubscriptionId: leftover.id,
        licenseId: order.licenseId,
        orderId: order.id,
        reason: reason === "live_subscription" ? "duplicate" : "order_mismatch",
        resellerId: order.resellerId,
      },
      at,
    );
  }
  await recordEvent(tx, SYSTEM, {
    action: "order.mismatch",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId: order.licenseId,
    resellerId: order.resellerId,
    at,
    data: { orderId: order.id, reason, isRetryable: isRetryableReason },
  });
  await emitNotice(tx, {
    type: "order.mismatch",
    vendorId: order.vendorId,
    resellerId: order.resellerId,
    mode: modeOf(order.mode),
    subject: { type: "order", ref: order.id, name: customer.name },
    data: {
      orderId: order.id,
      reason,
      isRetryable: isRetryableReason,
      amount: order.amount,
      currency: order.currency,
      isSubscriptionCanceled,
    },
    dedupeKey: `order.mismatch:${order.id}:${reason}`,
    at,
  });
  return { result: "mismatch" };
}

async function buyerRecipients(tx: Tx, order: OrderRow) {
  const all = await contactsOf(tx, order, order.customerId);
  const [buyer] =
    order.storeCustomerId === null
      ? []
      : await tx
          .select({ email: storeCustomers.email })
          .from(storeCustomers)
          .where(
            and(
              eq(storeCustomers.vendorId, order.vendorId),
              eq(storeCustomers.mode, order.mode),
              eq(storeCustomers.id, order.storeCustomerId),
            ),
          );
  const own = all.filter((contact) => contact.email.toLowerCase() === buyer?.email.toLowerCase());
  return own.length > 0 ? own : all;
}

async function mailBuyer(
  deps: Deps,
  tx: Tx,
  order: OrderRow,
  issued: Awaited<ReturnType<typeof issueStoreLicense>>,
  isNewKey: boolean,
) {
  const recipients = await buyerRecipients(tx, order);
  if (recipients.length === 0) {
    return;
  }
  if (isNewKey) {
    await emailLicenseKey(tx, deps, issued.license, recipients, issued.licenseKey);
  }
  const context = await licenseMailContext(tx, deps, issued.license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "order_ready",
      recipients,
      values: (contact) => ({
        "order.total": formatMoney(
          chargedAmountOf(order),
          order.currency,
          resolveLocale(contact.locale) ?? SOURCE_LOCALE,
        ),
        "portal.url": context.portalUrl,
      }),
    });
  }
}

function subscriptionKindOf(order: OrderRow): SubscriptionKind {
  if (order.kind === "reseller" || order.kind === "support") {
    return order.kind;
  }
  return "license";
}

async function insertSubscription(
  deps: Deps,
  tx: Tx,
  order: OrderRow,
  input: { licenseId: string | null; resellerId?: string; facts: PaymentFacts; at: Date },
) {
  const { licenseId, facts, at } = input;
  const subscription = facts.subscription;
  if (subscription === null || order.stripeConnectionId === null) {
    return;
  }
  const id = newId("sub_", at);
  const [inserted] = await tx
    .insert(subscriptions)
    .values({
      id,
      vendorId: order.vendorId,
      productId: order.productId,
      mode: order.mode,
      licenseId,
      stripeConnectionId: order.stripeConnectionId,
      stripeSubscriptionId: subscription.id,
      kind: subscriptionKindOf(order),
      resellerId: input.resellerId ?? order.resellerId,
      status: subscription.status,
      currentPeriodStart: new Date(subscription.periodStart),
      currentPeriodEnd: new Date(subscription.periodEnd),
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      defaultPaymentMethod: subscription.defaultPaymentMethod,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: subscriptions.stripeSubscriptionId })
    .returning({ id: subscriptions.id });
  if (inserted) {
    await recordEvent(tx, SYSTEM, {
      action: "subscription.created",
      vendorId: order.vendorId,
      productId: order.productId,
      mode: order.mode,
      customerId: order.customerId,
      licenseId,
      resellerId: order.resellerId,
      at,
      data: { subscriptionId: id, stripeSubscriptionId: subscription.id, orderId: order.id },
    });
    if (licenseId !== null && order.kind !== "support" && LIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
      await followSubscriptionPeriod(
        deps,
        tx,
        { id, vendorId: order.vendorId, licenseId },
        { startsAt: new Date(subscription.periodStart), endsAt: new Date(subscription.periodEnd) },
      );
    }
  }
  await requestSync(
    tx,
    { vendorId: order.vendorId, mode: order.mode, id: order.stripeConnectionId },
    subscription.id,
    at,
  );
}

export interface FulfillOptions {
  actor: Actor;
  onIssueError: "mismatch" | "throw";
}

async function resellerOfOrder(deps: Deps, tx: Tx, order: OrderRow, facts: PaymentFacts) {
  const recipients = await buyerRecipients(tx, order);
  const [customer] = await tx
    .select({ name: customers.name })
    .from(customers)
    .where(
      and(eq(customers.vendorId, order.vendorId), eq(customers.mode, order.mode), eq(customers.id, order.customerId)),
    );
  const contactEmail = recipients[0]?.email;
  if (!customer || !contactEmail) {
    throw new AppError("invalid_transition", defineMessage("the buyer of this order has no contact"));
  }
  const { reseller } = await provisionSoldReseller(
    deps,
    tx,
    {
      scope: { vendorId: order.vendorId, productId: order.productId, mode: order.mode },
      planId: termsOf(order).planId,
      name: customer.name,
      contactEmail,
      paidThroughAt: facts.paidThroughAt === null ? null : new Date(facts.paidThroughAt),
    },
    SYSTEM,
  );
  if (facts.charge?.disputed) {
    await suspendResellerByPayment(tx, reseller, deps.now(), "dispute");
  }
  return reseller;
}

async function fulfillResellerOrder(
  deps: Deps,
  tx: Tx,
  order: OrderRow,
  facts: PaymentFacts,
  options: FulfillOptions & { at: Date; failed: (error: AppError) => Promise<Fulfilled> },
): Promise<Fulfilled> {
  const { at } = options;
  let reseller: Awaited<ReturnType<typeof resellerOfOrder>>;
  try {
    reseller = await tx.transaction((savepoint) => resellerOfOrder(deps, savepoint, order, facts));
  } catch (error) {
    if (!(error instanceof AppError)) {
      throw error;
    }
    return options.failed(error);
  }
  await insertSubscription(deps, tx, order, { licenseId: null, resellerId: reseller.id, facts, at });
  await tx
    .update(orders)
    .set({
      status: facts.charge?.refunded ? "refunded" : "paid",
      mismatchReason: null,
      soldResellerId: reseller.id,
      paidAt: order.paidAt ?? at,
      stripePaymentIntentId: facts.paymentIntentId,
      stripeSubscriptionId: facts.subscription?.id ?? null,
      terms: storedTermsOf(order, facts, at) as unknown as Record<string, unknown>,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
  await recordEvent(tx, options.actor, {
    action: "order.paid",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    resellerId: order.resellerId,
    at,
    data: {
      orderId: order.id,
      kind: order.kind,
      resellerId: reseller.id,
      amount: order.amount,
      currency: order.currency,
      retried: order.status === "mismatch",
    },
  });
  return { result: "applied" };
}

export async function fulfillOrder(
  deps: Deps,
  tx: Tx,
  order: OrderRow,
  facts: PaymentFacts,
  options: FulfillOptions,
): Promise<Fulfilled> {
  const at = deps.now();
  const difference = paymentDifference(order, facts, await stripeCustomerOf(tx, order));
  if (difference !== null) {
    return markMismatch(tx, order, difference, facts, at);
  }
  const scope: StoreLicenseScope = {
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    resellerId: order.resellerId,
  };
  const failed = async (error: AppError): Promise<Fulfilled> => {
    if (options.onIssueError === "throw") {
      throw error;
    }
    return markMismatch(tx, order, reasonOf(error), facts, at);
  };
  if (order.kind === "reseller") {
    return fulfillResellerOrder(deps, tx, order, facts, { ...options, at, failed });
  }
  const target = order.licenseId;
  if (target !== null && !isAddition(order) && (await hasLiveSubscription(tx, { ...scope, id: target }))) {
    return markMismatch(tx, order, "live_subscription", facts, at);
  }
  let issued: Awaited<ReturnType<typeof issueStoreLicense>> | null = null;
  try {
    issued = await tx.transaction(async (savepoint) => {
      if (isAddition(order)) {
        return { license: await applyAddition(savepoint, scope, order, isReversed(facts), at), licenseKey: "" };
      }
      const terms = await licenseTerms(savepoint, order, facts, at);
      if (target === null) {
        return issueStoreLicense(savepoint, scope, order.customerId, terms, at);
      }
      const current = await lockStoreLicense(savepoint, scope, target);
      if (current) {
        assertContractKept(current, terms.contractEndsAt);
      }
      return { license: await applyStoreTerms(savepoint, scope, target, terms, at), licenseKey: "" };
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      throw error;
    }
    return failed(error);
  }
  const licenseId = issued.license.id;
  await insertSubscription(deps, tx, order, { licenseId, facts, at });
  const status = facts.charge?.refunded ? "refunded" : "paid";
  await tx
    .update(orders)
    .set({
      status,
      mismatchReason: null,
      licenseId,
      paidAt: order.paidAt ?? at,
      stripePaymentIntentId: facts.paymentIntentId,
      stripeSubscriptionId: facts.subscription?.id ?? null,
      terms: storedTermsOf(order, facts, at) as unknown as Record<string, unknown>,
      updatedAt: at,
    })
    .where(eq(orders.id, order.id));
  await recordEvent(tx, options.actor, {
    action: "order.paid",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId,
    resellerId: order.resellerId,
    at,
    data: {
      orderId: order.id,
      kind: order.kind,
      amount: order.amount,
      currency: order.currency,
      retried: order.status === "mismatch",
    },
  });
  if (target !== null) {
    await markTrialConverted(tx, issued.license, "store", options.actor, at);
  }
  await mailBuyer(deps, tx, order, issued, target === null);
  return { result: "applied" };
}

function isAddition(order: OrderRow): boolean {
  return order.kind === "support" || order.kind === "perpetual_extension";
}

function isReversed(facts: PaymentFacts): boolean {
  return facts.charge?.refunded === true || facts.charge?.disputed === true;
}

function storedTermsOf(order: OrderRow, facts: PaymentFacts, at: Date): StoredTerms {
  const terms = termsOf(order);
  const isApplied = order.kind === "perpetual_extension" && terms.extension && !isReversed(facts);
  return {
    ...terms,
    ...(isApplied ? { extension: { ...terms.extension, appliedAt: at.toISOString() } } : {}),
    payment: facts,
    appliedAt: at.toISOString(),
  } as StoredTerms;
}

async function applyAddition(tx: Tx, scope: StoreLicenseScope, order: OrderRow, isSkipped: boolean, at: Date) {
  const license = order.licenseId === null ? null : await lockStoreLicense(tx, scope, order.licenseId);
  if (license?.term !== "perpetual" || license.status === "revoked") {
    throw new AppError(
      "invalid_transition",
      defineMessage("only a perpetual license that is not revoked can get this"),
    );
  }
  if (isSkipped) {
    return license;
  }
  const current = commercialTermsOf(await licenseCommercialOf(tx, license, "update"));
  const terms = termsOf(order);
  const extra = { orderId: order.id };
  if (order.kind === "support") {
    const quote = terms.quote as { supportLevel: string | null; supportAmount: number };
    await changeStoreCommercial(
      tx,
      license,
      { ...current, supportLevel: quote.supportLevel ?? current.supportLevel, supportAmount: quote.supportAmount },
      at,
      extra,
    );
    return license;
  }
  const extension = terms.extension;
  if (!extension) {
    throw new Error(`order ${order.id} has no extension terms`);
  }
  const overrides = await overridesFor(tx, license);
  return changeStoreTerms(
    tx,
    scope,
    license.id,
    {
      planId: license.planId,
      featuresAdd: overrides.featuresAdd,
      maxActivations: extension.to.instances,
      scheduledMaxActivations: license.scheduledMaxActivations,
      commercial: {
        ...current,
        priceAmount: (current.priceAmount ?? 0) + order.amount,
        addons: { ...current.addons, limit: extension.to.limits },
      },
    },
    at,
    extra,
  );
}
