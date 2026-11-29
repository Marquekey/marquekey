import { EXISTING_SUBSCRIPTION_STATUSES, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import {
  type CloudPriceInterval,
  cloudPlanPrices,
  cloudPlans,
  cloudPlanVersions,
  vendorPlans,
} from "@marquekey/db/cloud-plans";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { isInvoicedNow, planChangeEffectOf } from "@marquekey/platform/cloud-billing/cloud-billing.contract";
import { addDays } from "@marquekey/platform/time";
import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { newLiveLicensesBlockOf, planUsageOf } from "../cloud-plans/cloud-plans.limits.ts";
import { appliedPlanOf, PLAN_CHANGE_PATH } from "../cloud-plans/cloud-plans.service.ts";
import { refreshActiveLicenses } from "../cloud-plans/cloud-plans.snapshot.ts";
import { dunningDaysOf } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { assertFreeVendorAvailable } from "../vendors/vendors.service.ts";
import {
  applySubscription,
  assertCloud,
  currentVendorPlanOf,
  readBillingSettings,
  recurringPriceOf,
  stripeClientOf,
} from "./cloud-billing.service.ts";
import {
  type FormParams,
  StripeApiError,
  type StripeClient,
  type StripeSubscriptionObject,
} from "./cloud-billing.stripe.ts";

const PAYMENT_ERROR_MAX_LENGTH = 200;
const INACTIVE_STATUSES = new Set(["canceled", "incomplete_expired"]);

export interface PlanChoice {
  planId: string;
  interval: CloudPriceInterval;
}

async function viaStripe<T>(deps: Pick<Deps, "log">, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof StripeApiError)) {
      throw error;
    }
    if (error.type === "card_error" || error.status === 402) {
      throw new AppError("payment_failed", defineMessage("the payment failed: {reason}"), { reason: error.message });
    }
    deps.log("cloud.billing.stripe_failed", { status: error.status, code: error.code ?? "", error: error.message });
    throw new AppError("stripe_unavailable", defineMessage("Stripe could not be reached; try again in a moment"));
  }
}

function notConfigured() {
  return new AppError("billing_not_configured", defineMessage("billing is not set up on this instance yet"));
}

async function requireStripe(deps: Deps) {
  const settings = await readBillingSettings(deps.db);
  if (!settings?.stripeSecretKeyEnc) {
    throw notConfigured();
  }
  return { settings, stripe: await stripeClientOf(deps, settings.stripeSecretKeyEnc) };
}

async function readSubscriptionRow(deps: Pick<Deps, "db">, vendorId: string) {
  const [row] = await deps.db.select().from(vendorSubscriptions).where(eq(vendorSubscriptions.vendorId, vendorId));
  return row ?? null;
}

function existsInStripe(row: { status: string }) {
  return EXISTING_SUBSCRIPTION_STATUSES.some((status) => status === row.status);
}

function billingUrl(deps: Pick<Deps, "config">, query = "") {
  return new URL(`${PLAN_CHANGE_PATH}${query}`, deps.config.MARQUEKEY_PUBLIC_URL).toString();
}

async function resolvePurchase(deps: Deps, vendorId: string, input: PlanChoice, currency: string) {
  const current = await currentVendorPlanOf(deps.db, vendorId);
  if (current?.isManagedByOperator) {
    throw new AppError(
      "plan_managed_by_operator",
      defineMessage("the plan of this vendor is managed by the operator; ask them to change it"),
    );
  }
  const [found] = await deps.db
    .select({ plan: cloudPlans, price: cloudPlanPrices })
    .from(cloudPlanPrices)
    .innerJoin(cloudPlans, eq(cloudPlans.id, cloudPlanPrices.planId))
    .where(
      and(
        eq(cloudPlanPrices.planId, input.planId),
        eq(cloudPlanPrices.interval, input.interval),
        eq(cloudPlanPrices.currency, currency),
        eq(cloudPlanPrices.active, true),
        eq(cloudPlans.kind, "standard"),
        eq(cloudPlans.public, true),
        eq(cloudPlans.selfService, true),
        isNull(cloudPlans.archivedAt),
      ),
    );
  if (!found) {
    throw new AppError("not_found", defineMessage("this plan is not on sale with that billing period"));
  }
  if (found.price.amount === 0) {
    throw new AppError(
      "invalid_request",
      defineMessage("planId: a free plan has no checkout; cancel the subscription to go back to it"),
      {},
      { setting: "planId" },
    );
  }
  return found;
}

type Purchase = Awaited<ReturnType<typeof resolvePurchase>>;

async function ensurePlanProduct(deps: Deps, stripe: StripeClient, purchase: Purchase) {
  if (purchase.price.stripeProductId) {
    return purchase.price.stripeProductId;
  }
  const { plan, price } = purchase;
  const product = await stripe.createProduct(
    { name: plan.name, metadata: { planId: plan.id, interval: price.interval } },
    `product:${plan.id}:${price.interval}:${price.currency}`,
  );
  const key = and(
    eq(cloudPlanPrices.planId, plan.id),
    eq(cloudPlanPrices.interval, price.interval),
    eq(cloudPlanPrices.currency, price.currency),
  );
  await deps.db
    .update(cloudPlanPrices)
    .set({ stripeProductId: product.id })
    .where(and(key, isNull(cloudPlanPrices.stripeProductId)));
  const [stored] = await deps.db.select().from(cloudPlanPrices).where(key);
  return stored?.stripeProductId ?? product.id;
}

async function ensureCustomer(deps: Deps, stripe: StripeClient, vendorId: string) {
  const stored = await readSubscriptionRow(deps, vendorId);
  if (stored) {
    return stored.stripeCustomerId;
  }
  const [vendor] = await deps.db.select({ name: vendors.name }).from(vendors).where(eq(vendors.id, vendorId));
  const customer = await stripe.createCustomer(
    { name: vendor?.name ?? vendorId, metadata: { vendorId } },
    `customer:${vendorId}`,
  );
  await deps.db
    .insert(vendorSubscriptions)
    .values({ vendorId, stripeCustomerId: customer.id, status: "incomplete_expired" })
    .onConflictDoNothing();
  const row = await readSubscriptionRow(deps, vendorId);
  if (!row) {
    throw new Error("the customer of the vendor was not stored");
  }
  return row.stripeCustomerId;
}

function lineOf(productId: string, amount: number, currency: string, interval: CloudPriceInterval) {
  return { price_data: { product: productId, unit_amount: amount, currency, recurring: { interval } }, quantity: 1 };
}

function subscriptionExists() {
  return new AppError(
    "subscription_exists",
    defineMessage("this vendor already has a subscription; change its plan instead"),
  );
}

async function applyRead(deps: Deps, vendorId: string, subscription: StripeSubscriptionObject, readAt: Date) {
  const applied = await deps.db.transaction((tx) => applySubscription(tx, vendorId, subscription, readAt));
  if (applied.isPlanChanged) {
    await refreshActiveLicenses(deps, vendorId);
  }
}

export async function createCheckout(deps: Deps, principal: Principal, input: PlanChoice) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const { vendorId } = principal;
  const { settings, stripe } = await requireStripe(deps);
  const purchase = await resolvePurchase(deps, vendorId, input, settings.currency);
  const stored = await readSubscriptionRow(deps, vendorId);
  if (stored && existsInStripe(stored)) {
    throw subscriptionExists();
  }
  const session = await viaStripe(deps, async () => {
    const customerId = await ensureCustomer(deps, stripe, vendorId);
    const alive = await stripe.listSubscriptions({ customer: customerId });
    if (alive.some(existsInStripe)) {
      throw subscriptionExists();
    }
    for (const open of await stripe.listOpenCheckoutSessions(customerId)) {
      await stripe.expireCheckoutSession(open.id, `expire:${open.id}`);
    }
    const productId = await ensurePlanProduct(deps, stripe, purchase);
    const { price } = purchase;
    return stripe.createCheckoutSession(
      {
        mode: "subscription",
        customer: customerId,
        client_reference_id: vendorId,
        line_items: [lineOf(productId, price.amount, price.currency, price.interval)],
        subscription_data: { metadata: { vendorId } },
        payment_method_types: ["card"],
        billing_address_collection: "required",
        success_url: billingUrl(deps, "?checkout=success"),
        cancel_url: billingUrl(deps, "?checkout=cancelled"),
      },
      crypto.randomUUID(),
    );
  });
  if (!session.url) {
    throw new Error("Stripe did not return the URL of the Checkout session");
  }
  await deps.db.transaction((tx) =>
    recordForPrincipal(tx, principal, {
      action: "billing.checkout_started",
      vendorId,
      at: deps.now(),
      data: { planId: input.planId, interval: input.interval },
    }),
  );
  return { url: session.url };
}

function paymentRequired() {
  return new AppError("payment_required", defineMessage("the last payment failed; update the payment method first"));
}

function subscriptionRequired() {
  return new AppError("subscription_required", defineMessage("this vendor has no subscription; start a checkout"));
}

export async function changeSubscription(deps: Deps, principal: Principal, input: PlanChoice) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const { vendorId } = principal;
  const stored = await readSubscriptionRow(deps, vendorId);
  if (!stored?.stripeSubscriptionId || !existsInStripe(stored)) {
    throw subscriptionRequired();
  }
  if (stored.status !== "active" && stored.status !== "trialing") {
    throw paymentRequired();
  }
  const { settings, stripe } = await requireStripe(deps);
  const purchase = await resolvePurchase(deps, vendorId, input, settings.currency);
  const subscriptionId = stored.stripeSubscriptionId;
  const readAt = deps.now();
  const updated = await viaStripe(deps, async () => {
    const current = await stripe.getSubscription(subscriptionId);
    const productId = await ensurePlanProduct(deps, stripe, purchase);
    const [planItem, ...extra] = current.items.data;
    if (!planItem) {
      throw new Error(`the subscription ${subscriptionId} has no plan item`);
    }
    const isNow = isInvoicedNow(planChangeEffectOf(recurringPriceOf(current), purchase.price));
    const changes: FormParams[] = [
      {
        id: planItem.id,
        ...lineOf(productId, purchase.price.amount, purchase.price.currency, purchase.price.interval),
      },
      ...extra.map((item) => ({ id: item.id, deleted: true })),
    ];
    return stripe.updateSubscription(
      subscriptionId,
      {
        items: changes,
        cancel_at_period_end: false,
        proration_behavior: isNow ? "always_invoice" : "create_prorations",
        ...(isNow ? { payment_behavior: "error_if_incomplete" } : {}),
      },
      crypto.randomUUID(),
    );
  });
  await applyRead(deps, vendorId, updated, readAt);
  return getVendorBilling(deps, principal);
}

export async function setCancelAtPeriodEnd(deps: Deps, principal: Principal, isCancelling: boolean) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const { vendorId } = principal;
  const stored = await readSubscriptionRow(deps, vendorId);
  if (!stored?.stripeSubscriptionId || !existsInStripe(stored)) {
    throw subscriptionRequired();
  }
  const { stripe } = await requireStripe(deps);
  if (isCancelling) {
    await deps.db.transaction(async (tx) => {
      await assertFreeVendorAvailable(tx, principal.userId, vendorId);
      await tx
        .update(vendorSubscriptions)
        .set({ cancelAtPeriodEnd: true })
        .where(eq(vendorSubscriptions.vendorId, vendorId));
    });
  }
  const subscriptionId = stored.stripeSubscriptionId;
  const readAt = deps.now();
  const updated = await viaStripe(deps, () =>
    stripe.updateSubscription(subscriptionId, { cancel_at_period_end: isCancelling }, crypto.randomUUID()),
  ).catch(async (error: unknown) => {
    if (isCancelling) {
      await deps.db
        .update(vendorSubscriptions)
        .set({ cancelAtPeriodEnd: stored.cancelAtPeriodEnd })
        .where(eq(vendorSubscriptions.vendorId, vendorId));
    }
    throw error;
  });
  await applyRead(deps, vendorId, updated, readAt);
  return getVendorBilling(deps, principal);
}

export async function cancelSubscriptionNow(deps: Deps, vendorId: string): Promise<boolean> {
  const stored = await readSubscriptionRow(deps, vendorId);
  if (!stored?.stripeSubscriptionId || !existsInStripe(stored)) {
    return false;
  }
  const { stripe } = await requireStripe(deps);
  const subscriptionId = stored.stripeSubscriptionId;
  const readAt = deps.now();
  const canceled = await viaStripe(deps, () =>
    stripe.cancelSubscription(subscriptionId, { prorate: false, invoice_now: false }, `deletion-${subscriptionId}`),
  );
  await applyRead(deps, vendorId, canceled, readAt);
  return true;
}

export async function syncSubscription(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  const stored = await readSubscriptionRow(deps, principal.vendorId);
  if (!stored) {
    return getVendorBilling(deps, principal);
  }
  const { stripe } = await requireStripe(deps);
  const readAt = deps.now();
  const subscriptions = await viaStripe(deps, () => stripe.listSubscriptions({ customer: stored.stripeCustomerId }));
  const alive = subscriptions.find(existsInStripe);
  if (alive) {
    await applyRead(deps, principal.vendorId, alive, readAt);
  }
  return getVendorBilling(deps, principal);
}

export async function createPortalSession(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const { settings, stripe } = await requireStripe(deps);
  const configuration = settings.portalConfigurationId;
  if (!configuration) {
    throw notConfigured();
  }
  const stored = await readSubscriptionRow(deps, principal.vendorId);
  if (!stored) {
    throw new AppError("billing_no_customer", defineMessage("this vendor has no payments yet; choose a plan first"));
  }
  const session = await viaStripe(deps, () =>
    stripe.createBillingPortalSession({
      customer: stored.stripeCustomerId,
      configuration,
      return_url: billingUrl(deps),
    }),
  );
  return { url: session.url };
}

async function purchasablePlans(deps: Deps, currency: string) {
  const now = deps.now();
  const plans = await deps.db
    .select()
    .from(cloudPlans)
    .where(
      and(
        eq(cloudPlans.kind, "standard"),
        eq(cloudPlans.public, true),
        eq(cloudPlans.selfService, true),
        isNull(cloudPlans.archivedAt),
      ),
    )
    .orderBy(asc(cloudPlans.position), asc(cloudPlans.id));
  const ids = plans.map((plan) => plan.id);
  if (ids.length === 0) {
    return [];
  }
  const versions = await deps.db
    .select()
    .from(cloudPlanVersions)
    .where(and(inArray(cloudPlanVersions.planId, ids), lte(cloudPlanVersions.effectiveFrom, now)))
    .orderBy(desc(cloudPlanVersions.effectiveFrom));
  const prices = await deps.db
    .select()
    .from(cloudPlanPrices)
    .where(
      and(
        inArray(cloudPlanPrices.planId, ids),
        eq(cloudPlanPrices.currency, currency),
        eq(cloudPlanPrices.active, true),
      ),
    );
  return plans.flatMap((plan) => {
    const version = versions.find((candidate) => candidate.planId === plan.id);
    if (!version) {
      return [];
    }
    return [
      {
        id: plan.id,
        planKey: plan.key,
        name: plan.name,
        supportLevel: plan.supportLevel,
        sla: plan.sla,
        limits: {
          activeLicenses: version.maxActiveLicenses,
          products: version.maxProducts,
          users: version.maxUsers,
          domains: version.maxDomains,
        },
        hasCustomDomains: version.customDomains,
        hasPoweredBy: version.poweredBy,
        prices: prices
          .filter((price) => price.planId === plan.id)
          .map((price) => ({ interval: price.interval, amount: price.amount })),
      },
    ];
  });
}

async function standingOf(deps: Deps, vendorId: string) {
  const settings = await readSettings(deps.db, ["cloud.overLimit.noticePercents", "cloud.overLimit.graceDays"]);
  const [vendor] = await deps.db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, vendorId));
  return {
    status: vendor?.status ?? "active",
    graceDays: settings["cloud.overLimit.graceDays"],
    noticePercents: settings["cloud.overLimit.noticePercents"],
  };
}

export async function getVendorBilling(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  const { vendorId } = principal;
  const now = deps.now();
  const settings = await readBillingSettings(deps.db);
  const currency = settings?.currency ?? "usd";
  const current = await currentVendorPlanOf(deps.db, vendorId);
  const applied = await appliedPlanOf(deps.db, vendorId, now);
  const [assignment] = await deps.db
    .select({ since: vendorPlans.since })
    .from(vendorPlans)
    .where(eq(vendorPlans.vendorId, vendorId));
  const stored = await readSubscriptionRow(deps, vendorId);
  const hasSubscription = stored !== null && !INACTIVE_STATUSES.has(stored.status);
  const standing = await standingOf(deps, vendorId);
  const block = await newLiveLicensesBlockOf(deps.db, vendorId, now);
  const graceEndsAt =
    block?.blockedAt ?? (applied?.overLimitSince ? addDays(applied.overLimitSince, standing.graceDays) : null);
  return {
    hasBilling: settings?.stripeSecretKeyEnc != null,
    hasCustomer: stored !== null,
    currency,
    plan: current
      ? {
          id: current.id,
          planKey: current.key,
          name: current.name,
          isManagedByOperator: current.isManagedByOperator,
          since: assignment?.since.toISOString() ?? null,
        }
      : null,
    limits: applied
      ? {
          activeLicenses: applied.maxActiveLicenses,
          products: applied.maxProducts,
          users: applied.maxUsers,
          domains: applied.maxDomains,
        }
      : null,
    usage: await planUsageOf(deps.db, vendorId, now),
    overLimitSince: applied?.overLimitSince?.toISOString() ?? null,
    overLimitGraceEndsAt: graceEndsAt?.toISOString() ?? null,
    noticePercent: standing.noticePercents.length > 0 ? Math.min(...standing.noticePercents) : null,
    status: standing.status,
    readOnlyAt:
      stored?.pastDueSince && hasSubscription
        ? addDays(stored.pastDueSince, (await dunningDaysOf(deps.db)).readOnlyAfterDays).toISOString()
        : null,
    subscription:
      stored && hasSubscription
        ? {
            status: stored.status,
            currentPeriodEnd: stored.currentPeriodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: stored.cancelAtPeriodEnd,
            pastDueSince: stored.pastDueSince?.toISOString() ?? null,
            lastPaymentError: stored.lastPaymentError?.slice(0, PAYMENT_ERROR_MAX_LENGTH) ?? null,
            price:
              stored.priceAmount !== null && stored.priceInterval !== null
                ? { amount: stored.priceAmount, interval: stored.priceInterval }
                : null,
          }
        : null,
    plans: await purchasablePlans(deps, currency),
  };
}
