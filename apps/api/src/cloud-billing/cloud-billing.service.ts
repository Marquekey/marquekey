import type { Db } from "@marquekey/db";
import {
  EXISTING_SUBSCRIPTION_STATUSES,
  platformBillingSettings,
  platformStripeEvents,
  VENDOR_SUBSCRIPTION_STATUSES,
  type VendorSubscriptionStatus,
  vendorSubscriptions,
} from "@marquekey/db/cloud-billing";
import {
  CLOUD_PRICE_INTERVALS,
  type CloudPriceInterval,
  cloudPlanPrices,
  cloudPlans,
  type VendorPlanChangeReason,
  vendorPlans,
} from "@marquekey/db/cloud-plans";
import { defineMessage } from "@marquekey/i18n";
import type { RecurringPrice } from "@marquekey/platform/cloud-billing/cloud-billing.contract";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, notInArray } from "drizzle-orm";
import { recordEvent, recordInstanceEvent } from "../audit/audit.service.ts";
import { changeVendorPlan, DEV_PLAN_KEY, planIdOfKey } from "../cloud-plans/cloud-plans.service.ts";
import { emitStandingNotice, settleVendorStatus } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Actor, BaseDeps, Deps, Session, Tx } from "../infra/context.ts";
import { sha256Hex } from "../infra/encoding.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import {
  createHttpStripe,
  PLATFORM_STRIPE_API,
  StripeApiError,
  type StripeClient,
  type StripeSubscriptionObject,
} from "./cloud-billing.stripe.ts";

export const STRIPE_WEBHOOK_PATH = "/v1/cloud/stripe/webhook";
export const KEY_AAD = "platform_billing_settings:1:stripe_secret_key";
export const WEBHOOK_SECRET_AAD = "platform_billing_settings:1:webhook_secret";
export const MANUAL_WEBHOOK_SECRET_AAD = "platform_billing_settings:1:manual_webhook_secret";
export const LIVE_STATUSES: readonly VendorSubscriptionStatus[] = ["incomplete", "trialing", "active", "past_due"];
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "charge.refunded",
  "charge.dispute.created",
];
const SETTINGS_ID = 1;
const WEBHOOK_ERROR_MAX_LENGTH = 500;
const SYSTEM: Actor = { type: "system" };

type SettingsRow = typeof platformBillingSettings.$inferSelect;
type BillingDeps = Pick<Deps, "db" | "secrets" | "outbound" | "now" | "log">;

export async function assertCloud(deps: Pick<BaseDeps, "db">) {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    throw notFound("route");
  }
}

export function livemodeOf(secretKey: string): boolean | null {
  if (/^(sk|rk)_test_/.test(secretKey)) {
    return false;
  }
  if (/^(sk|rk)_live_/.test(secretKey)) {
    return true;
  }
  return null;
}

export async function readBillingSettings(db: Db | Tx) {
  const [row] = await db.select().from(platformBillingSettings).where(eq(platformBillingSettings.id, SETTINGS_ID));
  return row ?? null;
}

export async function stripeClientOf(deps: BillingDeps, sealedKey: string): Promise<StripeClient> {
  const key = await deps.secrets.open(deps.db, "instance", sealedKey, KEY_AAD);
  return createHttpStripe(key, deps.outbound.fetch, PLATFORM_STRIPE_API);
}

export async function webhookSecretsOf(deps: BillingDeps, settings: SettingsRow): Promise<string[]> {
  const secrets: string[] = [];
  if (settings.webhookSecretEnc) {
    secrets.push(await deps.secrets.open(deps.db, "instance", settings.webhookSecretEnc, WEBHOOK_SECRET_AAD));
  }
  if (settings.manualWebhookSecretEnc) {
    secrets.push(
      await deps.secrets.open(deps.db, "instance", settings.manualWebhookSecretEnc, MANUAL_WEBHOOK_SECRET_AAD),
    );
  }
  return secrets;
}

export async function recordWebhookError(deps: Pick<Deps, "db" | "now">, message: string) {
  await deps.db
    .update(platformBillingSettings)
    .set({ webhookLastErrorAt: deps.now(), webhookLastError: message.slice(0, WEBHOOK_ERROR_MAX_LENGTH) })
    .where(eq(platformBillingSettings.id, SETTINGS_ID));
}

async function countLiveSubscriptions(db: Db | Tx) {
  const [row] = await db
    .select({ total: count() })
    .from(vendorSubscriptions)
    .where(inArray(vendorSubscriptions.status, [...EXISTING_SUBSCRIPTION_STATUSES]));
  return row?.total ?? 0;
}

function assertNoLiveSubscriptions(live: number) {
  if (live > 0) {
    throw new AppError(
      "billing_has_subscriptions",
      defineMessage(
        "{subscriptions, plural, one {# vendor still has a live subscription in Stripe} other {# vendors still have a live subscription in Stripe}}",
      ),
      { subscriptions: live },
    );
  }
}

async function resetStripeIdentity(tx: Tx) {
  await tx.update(cloudPlanPrices).set({ stripeProductId: null });
  await tx
    .delete(vendorSubscriptions)
    .where(notInArray(vendorSubscriptions.status, [...EXISTING_SUBSCRIPTION_STATUSES]));
}

function webhookUrlOf(deps: Pick<Deps, "config">) {
  return new URL(STRIPE_WEBHOOK_PATH, deps.config.MARQUEKEY_PUBLIC_URL).toString();
}

async function settingsView(deps: Pick<Deps, "db" | "config">, row: SettingsRow | null) {
  const [last] = await deps.db
    .select({ type: platformStripeEvents.type, receivedAt: platformStripeEvents.receivedAt })
    .from(platformStripeEvents)
    .orderBy(desc(platformStripeEvents.receivedAt))
    .limit(1);
  const hasEndpoint = row?.webhookEndpointId != null && row.webhookSecretEnc != null;
  return {
    hasStripeKey: row?.stripeSecretKeyEnc != null,
    keyFingerprint: row?.stripeKeyFingerprint ?? null,
    keyLast4: row?.stripeKeyLast4 ?? null,
    livemode: row?.livemode ?? null,
    stripeAccountId: row?.stripeAccountId ?? null,
    currency: row?.currency ?? "usd",
    webhook: {
      hasEndpoint,
      hasManualSigning: row?.manualWebhookSecretEnc != null,
      endpointUrl: hasEndpoint ? webhookUrlOf(deps) : null,
      lastEvent: last ? { type: last.type, receivedAt: last.receivedAt.toISOString() } : null,
      lastError:
        row?.webhookLastErrorAt != null && row.webhookLastError != null
          ? { message: row.webhookLastError, at: row.webhookLastErrorAt.toISOString() }
          : null,
    },
    hasPortalConfiguration: row?.portalConfigurationId != null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function getBillingSettings(deps: Deps) {
  await assertCloud(deps);
  return settingsView(deps, await readBillingSettings(deps.db));
}

async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof StripeApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export async function deleteWebhookEndpoint(deps: BillingDeps, endpointId: string, sealedKey: string) {
  try {
    const stripe = await stripeClientOf(deps, sealedKey);
    await stripe.deleteWebhookEndpoint(endpointId);
  } catch (error) {
    if (error instanceof StripeApiError && error.status === 404) {
      return;
    }
    deps.log("cloud.billing.endpoint_cleanup_failed", { endpointId, error: String(error) });
  }
}

async function prepareStripe(
  deps: Deps,
  stripe: StripeClient,
  current: SettingsRow | null,
  input: { isSameKey: boolean; isIdentityChanged: boolean },
) {
  const endpointUrl = webhookUrlOf(deps);
  let endpoint: { id: string; sealedSecret: string; isCreated: boolean } | null = null;
  if (input.isSameKey && current?.webhookEndpointId && current.webhookSecretEnc) {
    const stored = current.webhookEndpointId;
    const found = await orNull(() => stripe.getWebhookEndpoint(stored));
    if (found && found.url !== endpointUrl) {
      await stripe.updateWebhookEndpoint(stored, { url: endpointUrl });
    }
    endpoint = found ? { id: stored, sealedSecret: current.webhookSecretEnc, isCreated: false } : null;
  }
  if (!endpoint) {
    const created = await stripe.createWebhookEndpoint({ url: endpointUrl, enabled_events: WEBHOOK_EVENTS });
    if (!created.secret) {
      throw new Error("Stripe did not return the signing secret of the endpoint");
    }
    endpoint = {
      id: created.id,
      sealedSecret: await deps.secrets.seal(deps.db, "instance", created.secret, WEBHOOK_SECRET_AAD),
      isCreated: true,
    };
  }
  let portalConfigurationId: string | null = null;
  const canReuse = current !== null && !input.isIdentityChanged;
  if (canReuse && current.portalConfigurationId) {
    const stored = current.portalConfigurationId;
    const found = await orNull(() => stripe.getBillingPortalConfiguration(stored));
    portalConfigurationId = found?.active ? stored : null;
  }
  portalConfigurationId ??= (
    await stripe.createBillingPortalConfiguration({
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        customer_update: { enabled: true, allowed_updates: ["email", "name", "address"] },
        subscription_update: { enabled: false },
        subscription_cancel: { enabled: false },
      },
    })
  ).id;
  return { endpoint, portalConfigurationId };
}

export async function updateBillingSettings(
  deps: Deps,
  session: Session,
  input: { stripeSecretKey: string; manualWebhookSecret?: string | null | undefined; currency?: string | undefined },
) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const key = input.stripeSecretKey;
  const livemode = livemodeOf(key);
  const stripe = createHttpStripe(key, deps.outbound.fetch, PLATFORM_STRIPE_API);
  const account = livemode === null ? null : await stripe.getAccount().catch(() => null);
  if (livemode === null || account === null) {
    throw new AppError("billing_key_invalid", defineMessage("Stripe did not accept this key"));
  }
  const fingerprint = (await sha256Hex(key)).slice(0, 16);
  const current = await readBillingSettings(deps.db);
  const isSameKey = current?.stripeKeyFingerprint === fingerprint;
  const isIdentityChanged =
    current?.stripeAccountId != null && (current.stripeAccountId !== account.id || current.livemode !== livemode);
  const currency = input.currency ?? current?.currency ?? "usd";
  const isCurrencyChanged = current !== null && current.currency !== currency;
  if (isIdentityChanged || isCurrencyChanged) {
    assertNoLiveSubscriptions(await countLiveSubscriptions(deps.db));
  }
  let prepared: Awaited<ReturnType<typeof prepareStripe>>;
  try {
    prepared = await prepareStripe(deps, stripe, current, { isSameKey, isIdentityChanged });
  } catch (error) {
    deps.log("cloud.billing.stripe_setup_failed", { error: String(error) });
    throw new AppError("stripe_unavailable", defineMessage("Stripe could not be configured; try again in a moment"));
  }
  const { endpoint, portalConfigurationId } = prepared;
  const discardCreatedEndpoint = async () => {
    if (endpoint.isCreated) {
      await stripe.deleteWebhookEndpoint(endpoint.id).catch((error: unknown) => {
        deps.log("cloud.billing.endpoint_cleanup_failed", { endpointId: endpoint.id, error: String(error) });
      });
    }
  };
  const now = deps.now();
  const sealedKey = await deps.secrets.seal(deps.db, "instance", key, KEY_AAD);
  let manualWebhookSecretEnc: string | null | undefined;
  if (input.manualWebhookSecret !== undefined) {
    manualWebhookSecretEnc =
      input.manualWebhookSecret === null
        ? null
        : await deps.secrets.seal(deps.db, "instance", input.manualWebhookSecret, MANUAL_WEBHOOK_SECRET_AAD);
  }
  const saved = await deps.db
    .transaction(async (tx) => {
      await tx.insert(platformBillingSettings).values({ id: SETTINGS_ID, updatedAt: now }).onConflictDoNothing();
      const [locked] = await tx
        .select()
        .from(platformBillingSettings)
        .where(eq(platformBillingSettings.id, SETTINGS_ID))
        .for("update");
      if (
        !locked ||
        locked.stripeKeyFingerprint !== (current?.stripeKeyFingerprint ?? null) ||
        locked.currency !== (current?.currency ?? "usd")
      ) {
        throw new AppError(
          "billing_settings_changed",
          defineMessage("the billing settings changed while this was being saved"),
        );
      }
      if (isIdentityChanged || isCurrencyChanged) {
        assertNoLiveSubscriptions(await countLiveSubscriptions(tx));
      }
      if (isIdentityChanged) {
        await resetStripeIdentity(tx);
      }
      const [row] = await tx
        .update(platformBillingSettings)
        .set({
          stripeSecretKeyEnc: sealedKey,
          stripeKeyFingerprint: fingerprint,
          stripeKeyLast4: key.slice(-4),
          livemode,
          stripeAccountId: account.id,
          webhookEndpointId: endpoint.id,
          webhookSecretEnc: endpoint.sealedSecret,
          ...(manualWebhookSecretEnc === undefined ? {} : { manualWebhookSecretEnc }),
          portalConfigurationId,
          currency,
          updatedAt: now,
          updatedBy: session.userId,
        })
        .where(eq(platformBillingSettings.id, SETTINGS_ID))
        .returning();
      if (!row) {
        throw new Error("the billing settings row is missing");
      }
      await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.settings_updated", now, {
        stripeAccountId: account.id,
        livemode,
        currency,
        isKeyChanged: !isSameKey,
        isIdentityChanged,
        hasManualWebhookSecret: row.manualWebhookSecretEnc !== null,
      });
      return row;
    })
    .catch(async (error: unknown) => {
      await discardCreatedEndpoint();
      throw error;
    });
  if (current?.stripeSecretKeyEnc && current.webhookEndpointId && current.webhookEndpointId !== endpoint.id) {
    await deleteWebhookEndpoint(deps, current.webhookEndpointId, current.stripeSecretKeyEnc);
  }
  return settingsView(deps, saved);
}

export async function deleteStripeKey(deps: Deps, session: Session) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const now = deps.now();
  const removed = await deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(platformBillingSettings)
      .where(eq(platformBillingSettings.id, SETTINGS_ID))
      .for("update");
    if (!locked?.stripeSecretKeyEnc) {
      return null;
    }
    assertNoLiveSubscriptions(await countLiveSubscriptions(tx));
    await resetStripeIdentity(tx);
    await tx
      .update(platformBillingSettings)
      .set({
        stripeSecretKeyEnc: null,
        stripeKeyFingerprint: null,
        stripeKeyLast4: null,
        livemode: null,
        stripeAccountId: null,
        webhookEndpointId: null,
        webhookSecretEnc: null,
        manualWebhookSecretEnc: null,
        portalConfigurationId: null,
        updatedAt: now,
        updatedBy: session.userId,
      })
      .where(eq(platformBillingSettings.id, SETTINGS_ID));
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.stripe_key_removed", now, {
      stripeAccountId: locked.stripeAccountId,
      livemode: locked.livemode,
    });
    return locked;
  });
  if (removed?.stripeSecretKeyEnc && removed.webhookEndpointId) {
    await deleteWebhookEndpoint(deps, removed.webhookEndpointId, removed.stripeSecretKeyEnc);
  }
  return { status: true as const };
}

function priceView(row: typeof cloudPlanPrices.$inferSelect) {
  return {
    planId: row.planId,
    interval: row.interval,
    currency: row.currency,
    amount: row.amount,
    isActive: row.active,
  };
}

export async function listPlanPrices(deps: Deps) {
  await assertCloud(deps);
  const plans = await deps.db
    .select({ id: cloudPlans.id, name: cloudPlans.name, kind: cloudPlans.kind })
    .from(cloudPlans)
    .where(isNull(cloudPlans.archivedAt))
    .orderBy(asc(cloudPlans.position), asc(cloudPlans.id));
  const prices = await deps.db.select().from(cloudPlanPrices);
  return {
    data: plans.map((plan) => ({
      planId: plan.id,
      planName: plan.name,
      kind: plan.kind,
      prices: prices.filter((price) => price.planId === plan.id).map(priceView),
    })),
  };
}

export async function updatePlanPrice(
  deps: Deps,
  session: Session,
  input: {
    planId: string;
    interval: CloudPriceInterval;
    currency?: string | undefined;
    amount: number;
    isActive: boolean;
  },
) {
  await assertCloud(deps);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [plan] = await tx
      .select({ id: cloudPlans.id, kind: cloudPlans.kind })
      .from(cloudPlans)
      .where(eq(cloudPlans.id, input.planId))
      .for("update");
    if (!plan) {
      throw new AppError("not_found", defineMessage("this plan does not exist"));
    }
    const currency = input.currency ?? (await readBillingSettings(tx))?.currency ?? "usd";
    const key = and(
      eq(cloudPlanPrices.planId, input.planId),
      eq(cloudPlanPrices.interval, input.interval),
      eq(cloudPlanPrices.currency, currency),
    );
    const [previous] = await tx.select().from(cloudPlanPrices).where(key);
    const [row] = await tx
      .insert(cloudPlanPrices)
      .values({
        planId: input.planId,
        interval: input.interval,
        currency,
        amount: input.amount,
        active: input.isActive,
      })
      .onConflictDoUpdate({
        target: [cloudPlanPrices.planId, cloudPlanPrices.interval, cloudPlanPrices.currency],
        set: { amount: input.amount, active: input.isActive },
      })
      .returning();
    if (!row) {
      throw new Error("the price row was not stored");
    }
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.plan_price_updated", now, {
      planId: input.planId,
      interval: input.interval,
      currency,
      from: previous ? { amount: previous.amount, isActive: previous.active } : null,
      to: { amount: row.amount, isActive: row.active },
    });
    return priceView(row);
  });
}

export async function currentVendorPlanOf(db: Db | Tx, vendorId: string) {
  const [row] = await db
    .select({
      id: cloudPlans.id,
      key: cloudPlans.key,
      name: cloudPlans.name,
      kind: cloudPlans.kind,
      position: cloudPlans.position,
      isSelfService: cloudPlans.selfService,
    })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, vendorId));
  if (!row) {
    return null;
  }
  return { ...row, isManagedByOperator: row.kind !== "standard" || !row.isSelfService };
}

export function recurringPriceOf(subscription: StripeSubscriptionObject): RecurringPrice | null {
  const interval = subscription.items.data[0]?.price.recurring?.interval;
  if (!interval) {
    return null;
  }
  const amount = subscription.items.data.reduce((sum, item) => sum + (item.price.unit_amount ?? 0) * item.quantity, 0);
  return { amount, interval };
}

function storedPriceOf(subscription: StripeSubscriptionObject) {
  const price = recurringPriceOf(subscription);
  const interval = CLOUD_PRICE_INTERVALS.find((known) => known === price?.interval);
  return price && interval
    ? { priceAmount: price.amount, priceInterval: interval }
    : { priceAmount: null, priceInterval: null };
}

type ApplyOutcome = "applied" | "stale" | "unmatched" | "double_checkout" | "ignored" | "unknown_vendor";

export interface Applied {
  outcome: ApplyOutcome;
  isPlanChanged: boolean;
}

async function planOfItems(tx: Tx, subscription: StripeSubscriptionObject) {
  const products = subscription.items.data.map((item) => item.price.product);
  const [match] = await tx
    .select({ planId: cloudPlanPrices.planId, position: cloudPlans.position })
    .from(cloudPlanPrices)
    .innerJoin(cloudPlans, eq(cloudPlans.id, cloudPlanPrices.planId))
    .where(and(isNotNull(cloudPlanPrices.stripeProductId), inArray(cloudPlanPrices.stripeProductId, products)))
    .limit(1);
  return match ?? null;
}

function reasonOf(from: { key: string; position: number } | null, toPosition: number): VendorPlanChangeReason {
  if (!from || from.key === DEV_PLAN_KEY) {
    return "checkout";
  }
  return toPosition >= from.position ? "upgrade" : "downgrade";
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the single writer of the plan of a vendor from Stripe (spec 05, 5.4); its steps only make sense read in order
export async function applySubscription(
  tx: Tx,
  vendorId: string,
  subscription: StripeSubscriptionObject,
  readAt: Date,
  lastPaymentError?: string | null,
): Promise<Applied> {
  const unchanged = (outcome: ApplyOutcome): Applied => ({ outcome, isPlanChanged: false });
  const [stored] = await tx
    .select()
    .from(vendorSubscriptions)
    .where(eq(vendorSubscriptions.vendorId, vendorId))
    .for("update");
  if (!stored) {
    return unchanged("unknown_vendor");
  }
  if (stored.stripeCustomerId !== subscription.customer) {
    return unchanged("unknown_vendor");
  }
  if (stored.stripeReadAt && stored.stripeReadAt > readAt) {
    return unchanged("stale");
  }
  const event = { vendorId, at: readAt };
  const status = VENDOR_SUBSCRIPTION_STATUSES.find((known) => known === subscription.status);
  if (status === undefined) {
    await recordEvent(tx, SYSTEM, {
      ...event,
      action: "billing.subscription_unmatched",
      data: {
        subscriptionId: subscription.id,
        status: subscription.status,
        productIds: subscription.items.data.map((item) => item.price.product),
      },
    });
    return unchanged("unmatched");
  }
  const isStoredLive =
    stored.stripeSubscriptionId != null &&
    stored.stripeSubscriptionId !== subscription.id &&
    LIVE_STATUSES.includes(stored.status);
  if (isStoredLive && LIVE_STATUSES.includes(status)) {
    await recordEvent(tx, SYSTEM, {
      ...event,
      action: "billing.double_checkout",
      data: { subscriptionId: subscription.id, currentSubscriptionId: stored.stripeSubscriptionId ?? "" },
    });
    return unchanged("double_checkout");
  }
  if (isStoredLive) {
    await recordEvent(tx, SYSTEM, {
      ...event,
      action: "billing.subscription_ignored",
      data: {
        subscriptionId: subscription.id,
        status,
        currentSubscriptionId: stored.stripeSubscriptionId,
        reason: "not_current",
      },
    });
    return unchanged("ignored");
  }
  const current = await currentVendorPlanOf(tx, vendorId);
  const isManaged = current?.isManagedByOperator === true;
  const isPaying = status === "active" || status === "trialing";
  if (isManaged && isPaying) {
    await recordEvent(tx, SYSTEM, {
      ...event,
      action: "billing.subscription_ignored",
      data: {
        subscriptionId: subscription.id,
        status,
        currentSubscriptionId: stored.stripeSubscriptionId,
        reason: "custom_plan",
      },
    });
    return unchanged("ignored");
  }

  let target: { planId: string; reason: VendorPlanChangeReason } | null = null;
  let rowPlanId = stored.planId;
  let pastDueSince = stored.pastDueSince;
  let outcome: ApplyOutcome = "applied";
  if (isPaying) {
    pastDueSince = null;
    const match = await planOfItems(tx, subscription);
    if (match) {
      target = { planId: match.planId, reason: reasonOf(current, match.position) };
      rowPlanId = match.planId;
    } else {
      outcome = "unmatched";
      await recordEvent(tx, SYSTEM, {
        ...event,
        action: "billing.subscription_unmatched",
        data: {
          subscriptionId: subscription.id,
          status,
          productIds: subscription.items.data.map((item) => item.price.product),
        },
      });
    }
  } else if (status === "past_due") {
    pastDueSince ??= readAt;
  } else if (status !== "incomplete") {
    const isDunning = status === "unpaid" || stored.pastDueSince !== null;
    pastDueSince = null;
    const devPlanId = await planIdOfKey(tx, DEV_PLAN_KEY);
    if (devPlanId && !isManaged) {
      target = { planId: devPlanId, reason: isDunning ? "dunning" : "downgrade" };
      rowPlanId = null;
    }
  }

  const isPlanChanged = target
    ? await changeVendorPlan(tx, SYSTEM, {
        vendorId,
        planId: target.planId,
        assignedBy: "stripe",
        reason: target.reason,
        at: readAt,
      })
    : false;
  const periodStart = subscription.items.data[0]?.current_period_start;
  const values = {
    stripeSubscriptionId: status === "canceled" ? null : subscription.id,
    status,
    planId: rowPlanId,
    currentPeriodStart: periodStart === undefined ? null : new Date(periodStart * 1000),
    currentPeriodEnd: new Date((subscription.items.data[0]?.current_period_end ?? 0) * 1000),
    ...storedPriceOf(subscription),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    pastDueSince,
    lastPaymentError: isPaying ? null : (lastPaymentError ?? stored.lastPaymentError),
    stripeReadAt: readAt,
    updatedAt: readAt,
  };
  await tx.update(vendorSubscriptions).set(values).where(eq(vendorSubscriptions.vendorId, vendorId));
  await recordEvent(tx, SYSTEM, {
    ...event,
    action: "billing.subscription_updated",
    data: {
      subscriptionId: subscription.id,
      status,
      planId: rowPlanId,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
    },
  });
  if (stored.pastDueSince === null && pastDueSince !== null) {
    await emitStandingNotice(tx, vendorId, "past_due", readAt);
  }
  if (!isPlanChanged) {
    await settleVendorStatus(tx, vendorId, readAt);
  }
  return { outcome, isPlanChanged };
}
