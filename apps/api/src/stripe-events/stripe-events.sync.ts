import type { Tx } from "@marquekey/db";
import { usageMeters } from "@marquekey/db/meters";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections, stripeEvents } from "@marquekey/db/stripe";
import { type MeterItems, type SubscriptionStatus, subscriptions } from "@marquekey/db/subscriptions";
import { addDays, addHours, addSeconds } from "@marquekey/platform/time";
import { and, asc, eq, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { followResellerSubscription } from "../enterprise/resellers/resellers.plans.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings, vendorSetting } from "../infra/settings.ts";
import { itemLineQuantity, type StripeInvoice, type StripeSubscription } from "../infra/stripe.ts";
import {
  lockStoreLicense,
  renewStoreLicense,
  resumeFromDunning,
  suspendForPayment,
} from "../licenses/licenses.store.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { renewalMarginDays } from "../prices/prices.scope.ts";
import { connectionClient } from "../stripe-connections/stripe-connections.service.ts";
import {
  LIVE_SUBSCRIPTION_STATUSES,
  onAttachedConnection,
  requestSyncOfDue,
  sellerOf,
} from "../subscriptions/subscriptions.service.ts";
import { recordMissingMeterItems } from "../usage/usage.anomalies.ts";
import { followSubscriptionPeriod, raiseBilledPrepaid } from "../usage/usage.periods.ts";
import { applyDueChanges, confirmChange, endSupport } from "./stripe-events.changes.ts";
import { paidThroughOf, type SubscriptionFacts, subscriptionFacts } from "./stripe-events.facts.ts";
import { SYSTEM } from "./stripe-events.fulfillment.ts";

type SubscriptionRow = typeof subscriptions.$inferSelect;

const FIRST_RETRY_SECONDS = 30;
const PAID_STATUSES: readonly SubscriptionStatus[] = ["active", "trialing"];
const DUNNING_STATUSES: readonly SubscriptionStatus[] = ["past_due", "unpaid"];

async function dunningDays(tx: Tx, row: SubscriptionRow): Promise<number | null> {
  const [settings] = await tx
    .select({ days: storeSettings.dunningSuspendAfterDays })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, row.vendorId),
        eq(storeSettings.productId, row.productId),
        eq(storeSettings.mode, row.mode),
      ),
    );
  return settings?.days ?? (await vendorSetting(tx, row.vendorId, "dunning.suspendAfterDays"));
}

async function applyToLicense(deps: Deps, tx: Tx, row: SubscriptionRow, facts: SubscriptionFacts, paid: Date | null) {
  if (row.licenseId === null) {
    return;
  }
  const scope = { vendorId: row.vendorId, productId: row.productId, mode: row.mode, resellerId: row.resellerId };
  const now = deps.now();
  const extra = { stripeSubscriptionId: facts.id };
  const license = await lockStoreLicense(tx, scope, row.licenseId);
  if (!license || license.status === "revoked" || license.term !== "subscription") {
    return;
  }
  const previous = license.paidThroughAt;
  const candidate = paid ?? previous ?? new Date(facts.periodEnd);
  const paidThroughAt = previous !== null && previous > candidate ? previous : candidate;
  await renewStoreLicense(
    tx,
    license,
    { paidThroughAt, contractEndsAt: addDays(paidThroughAt, await renewalMarginDays(tx, scope)) },
    now,
    extra,
  );
  const current = await lockStoreLicense(tx, scope, row.licenseId);
  if (!current) {
    return;
  }
  if (PAID_STATUSES.includes(facts.status)) {
    await resumeFromDunning(tx, current, now, extra);
    return;
  }
  const days = DUNNING_STATUSES.includes(facts.status) ? await dunningDays(tx, row) : null;
  if (days !== null && now >= addDays(paidThroughAt, days)) {
    await suspendForPayment(tx, current, "dunning", now, extra);
  }
}

async function recordChanges(tx: Tx, row: SubscriptionRow, facts: SubscriptionFacts, at: Date) {
  const base = {
    vendorId: row.vendorId,
    productId: row.productId,
    mode: row.mode,
    licenseId: row.licenseId,
    resellerId: sellerOf(row),
    at,
  };
  const data = { subscriptionId: row.id, stripeSubscriptionId: row.stripeSubscriptionId, status: facts.status };
  const isChanged =
    row.status !== facts.status ||
    row.cancelAtPeriodEnd !== facts.cancelAtPeriodEnd ||
    row.currentPeriodEnd?.toISOString() !== facts.periodEnd;
  if (isChanged) {
    await recordEvent(tx, SYSTEM, {
      action: "subscription.updated",
      ...base,
      data: { ...data, cancelAtPeriodEnd: facts.cancelAtPeriodEnd, currentPeriodEnd: facts.periodEnd },
    });
  }
  if (row.status !== facts.status && facts.status === "canceled") {
    await recordEvent(tx, SYSTEM, { action: "subscription.canceled", ...base, data });
  }
  if (row.status !== facts.status && facts.status === "past_due") {
    await recordEvent(tx, SYSTEM, { action: "subscription.past_due", ...base, data });
  }
}

async function meterItemsOf(tx: Tx, row: SubscriptionRow, subscription: StripeSubscription): Promise<MeterItems> {
  const meters = await tx
    .select({ id: usageMeters.id, productIds: usageMeters.stripeProductIds })
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, row.vendorId),
        eq(usageMeters.productId, row.productId),
        eq(usageMeters.mode, row.mode),
      ),
    );
  const meterOfProduct = new Map(
    meters.flatMap((meter) => {
      const product = meter.productIds[row.stripeConnectionId];
      return product === undefined ? [] : [[product, meter.id] as const];
    }),
  );
  return Object.fromEntries(
    subscription.items.data.flatMap((item) => {
      const meterId = meterOfProduct.get(item.price.product.id);
      return meterId === undefined ? [] : [[meterId, item.id]];
    }),
  );
}

async function followMeters(
  tx: Tx,
  row: SubscriptionRow,
  read: { subscription: StripeSubscription; invoices: readonly StripeInvoice[] },
  facts: SubscriptionFacts,
  now: Date,
): Promise<MeterItems> {
  if (row.kind !== "license" || row.licenseId === null) {
    return {};
  }
  const meterItems = await meterItemsOf(tx, row, read.subscription);
  const owner = { id: row.id, vendorId: row.vendorId, licenseId: row.licenseId };
  await recordMissingMeterItems(tx, owner, row.meterItems, meterItems, now);
  const start = Date.parse(facts.periodStart) / 1000;
  const billed = Object.fromEntries(
    Object.entries(meterItems).map(([meterId, itemId]) => [meterId, itemLineQuantity(read.invoices, itemId, start)]),
  );
  await raiseBilledPrepaid(tx, owner, new Date(facts.periodStart), billed);
  return meterItems;
}

async function applySubscription(
  deps: Deps,
  tx: Tx,
  id: string,
  read: { at: Date; subscription: StripeSubscription; invoices: readonly StripeInvoice[] },
): Promise<boolean> {
  const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("no key update");
  if (!row || (row.syncedAt !== null && row.syncedAt > read.at)) {
    return false;
  }
  const facts = subscriptionFacts(read.subscription);
  const now = deps.now();
  await confirmChange(tx, row, read.subscription.metadata.orderId, now);
  await applyDueChanges(tx, row, now);
  if (row.kind === "license") {
    await applyToLicense(deps, tx, row, facts, paidThroughOf(read.invoices));
  }
  if (row.kind === "reseller") {
    await followResellerSubscription(tx, row, { status: facts.status, paidThrough: paidThroughOf(read.invoices) }, now);
  }
  if (row.kind === "support" && row.status !== "canceled" && facts.status === "canceled") {
    const scope = { vendorId: row.vendorId, productId: row.productId, mode: row.mode, resellerId: row.resellerId };
    await endSupport(tx, scope, row.licenseId, now, { subscriptionId: row.id, reason: "subscription_canceled" });
  }
  await recordChanges(tx, row, facts, deps.now());
  const isNewCycle =
    row.kind === "license" &&
    LIVE_SUBSCRIPTION_STATUSES.includes(facts.status) &&
    row.currentPeriodStart?.toISOString() !== facts.periodStart;
  if (isNewCycle) {
    const window = { startsAt: new Date(facts.periodStart), endsAt: new Date(facts.periodEnd) };
    await followSubscriptionPeriod(deps, tx, row, window);
  }
  const meterItems = await followMeters(tx, row, read, facts, now);
  const isPaid = PAID_STATUSES.includes(facts.status);
  await tx
    .update(subscriptions)
    .set({
      status: facts.status,
      currentPeriodStart: new Date(facts.periodStart),
      currentPeriodEnd: new Date(facts.periodEnd),
      cancelAtPeriodEnd: facts.cancelAtPeriodEnd,
      defaultPaymentMethod: facts.defaultPaymentMethod,
      meterItems,
      ...(isPaid ? { lastPaymentError: null, lastPaymentFailedAt: null } : {}),
      syncedAt: read.at,
      updatedAt: deps.now(),
    })
    .where(eq(subscriptions.id, row.id));
  return true;
}

export async function syncSubscription(deps: Deps, id: string): Promise<boolean> {
  const [row] = await deps.db
    .select({ subscription: subscriptions, connection: stripeConnections })
    .from(subscriptions)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, subscriptions.vendorId),
        eq(stripeConnections.mode, subscriptions.mode),
        eq(stripeConnections.id, subscriptions.stripeConnectionId),
      ),
    )
    .where(eq(subscriptions.id, id));
  if (!row) {
    return false;
  }
  const client = await connectionClient(deps, row.connection);
  const at = deps.now();
  const subscription = await client.retrieveSubscription(row.subscription.stripeSubscriptionId);
  const invoices = row.subscription.kind === "support" ? [] : await client.listPaidInvoices(subscription.id);
  return deps.db.transaction((tx) => applySubscription(deps, tx, id, { at, subscription, invoices }));
}

interface Claimed {
  id: string;
  requestedAt: Date;
  attempts: number;
  failingSince: Date | null;
}

async function claimNext(deps: Deps, maxMinutes: number): Promise<Claimed | null> {
  return deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [row] = await tx
      .select({
        id: subscriptions.id,
        requestedAt: subscriptions.syncRequestedAt,
        attempts: subscriptions.syncAttempts,
        failingSince: subscriptions.syncFailingSince,
      })
      .from(subscriptions)
      .where(
        and(
          isNotNull(subscriptions.syncRequestedAt),
          or(isNull(subscriptions.syncRetryAt), lte(subscriptions.syncRetryAt, now)),
          onAttachedConnection(tx),
        ),
      )
      .orderBy(asc(subscriptions.syncRequestedAt), asc(subscriptions.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row?.requestedAt) {
      return null;
    }
    await tx
      .update(subscriptions)
      .set({ syncRetryAt: addSeconds(now, retryDelaySeconds(row.attempts, maxMinutes)) })
      .where(eq(subscriptions.id, row.id));
    return { id: row.id, requestedAt: row.requestedAt, attempts: row.attempts, failingSince: row.failingSince };
  });
}

export function retryDelaySeconds(attempts: number, maxMinutes: number): number {
  return Math.min(maxMinutes * 60, FIRST_RETRY_SECONDS * 2 ** Math.min(attempts, 20));
}

async function settle(deps: Deps, claimed: Claimed) {
  const finished = await deps.db
    .update(subscriptions)
    .set({ syncRequestedAt: null, syncRetryAt: null, syncAttempts: 0, syncFailingSince: null })
    .where(and(eq(subscriptions.id, claimed.id), eq(subscriptions.syncRequestedAt, claimed.requestedAt)))
    .returning({ id: subscriptions.id });
  if (finished.length === 0) {
    await deps.db
      .update(subscriptions)
      .set({ syncRetryAt: null, syncAttempts: 0, syncFailingSince: null })
      .where(eq(subscriptions.id, claimed.id));
  }
}

async function giveUp(deps: Deps, claimed: Claimed, hours: number) {
  await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [row] = await tx
      .update(subscriptions)
      .set({ syncRequestedAt: null, syncRetryAt: null, syncAttempts: 0, syncFailingSince: null })
      .where(eq(subscriptions.id, claimed.id))
      .returning();
    if (!row) {
      return;
    }
    const data = {
      subscriptionId: row.id,
      stripeSubscriptionId: row.stripeSubscriptionId,
      licenseId: row.licenseId,
      hours,
    };
    await recordEvent(tx, SYSTEM, {
      action: "subscription.sync_failed",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      licenseId: row.licenseId,
      resellerId: sellerOf(row),
      at: now,
      data,
    });
    await emitNotice(tx, {
      type: "subscription.sync_failed",
      vendorId: row.vendorId,
      resellerId: sellerOf(row),
      mode: modeOf(row.mode),
      subject: { type: "subscription", ref: row.id, name: row.stripeSubscriptionId },
      data,
      dedupeKey: `subscription.sync_failed:${row.id}:${now.toISOString()}`,
      at: now,
    });
  });
}

async function fail(deps: Deps, claimed: Claimed, error: unknown, settings: { maxMinutes: number; hours: number }) {
  const now = deps.now();
  deps.log("subscriptions.sync_failed", { subscriptionId: claimed.id, ...failureOf(error) });
  const failingSince = claimed.failingSince ?? now;
  if (now >= addHours(failingSince, settings.hours)) {
    await giveUp(deps, claimed, settings.hours);
    return;
  }
  const attempts = claimed.attempts + 1;
  await deps.db
    .update(subscriptions)
    .set({
      syncAttempts: attempts,
      syncFailingSince: failingSince,
      syncRetryAt: addSeconds(now, retryDelaySeconds(attempts, settings.maxMinutes)),
    })
    .where(eq(subscriptions.id, claimed.id));
}

export async function runDueSyncs(deps: Deps): Promise<number> {
  const values = await readSettings(deps.db, ["subscriptions.syncRetryMaxMinutes", "subscriptions.syncGiveUpHours"]);
  const settings = {
    maxMinutes: values["subscriptions.syncRetryMaxMinutes"],
    hours: values["subscriptions.syncGiveUpHours"],
  };
  let handled = 0;
  for (let claimed = await claimNext(deps, settings.maxMinutes); claimed; ) {
    try {
      await syncSubscription(deps, claimed.id);
      await settle(deps, claimed);
    } catch (error) {
      await fail(deps, claimed, error, settings);
    }
    handled += 1;
    claimed = await claimNext(deps, settings.maxMinutes);
  }
  return handled;
}

export async function sweepSubscriptions(deps: Deps): Promise<number> {
  const marked = await deps.db.transaction((tx) => requestSyncOfDue(tx, deps.now()));
  await runDueSyncs(deps);
  return marked.length;
}

export async function purgeStripeEvents(deps: Deps): Promise<number> {
  const days = (await readSettings(deps.db, ["stripe.eventsKeptDays"]))["stripe.eventsKeptDays"];
  const purged = await deps.db
    .delete(stripeEvents)
    .where(lt(stripeEvents.receivedAt, addDays(deps.now(), -days)))
    .returning({ id: stripeEvents.eventId });
  return purged.length;
}
