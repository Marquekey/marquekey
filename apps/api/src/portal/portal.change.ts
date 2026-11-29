import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import type { orders } from "@marquekey/db/orders";
import { planStoreTerms, storePlans } from "@marquekey/db/store-pricing";
import { INTERVAL_MONTHS, type Interval } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes, monthsBefore } from "@marquekey/platform/time";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { placeRules, placesTaken } from "../activations/activations.service.ts";
import { meterLinesForInterval } from "../enterprise/metering/metering.subscription.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { type FormParams, StripeApiError, type StripeSubscription } from "../infra/stripe.ts";
import { baseSupportLevel } from "../license-commercial/license-commercial.service.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import {
  type ChangeOrderTerms,
  type ChangeTerms,
  failOrder,
  insertLicenseOrder,
  planOf,
} from "../orders/orders.checkout.ts";
import type { StoreScope } from "../prices/prices.scope.ts";
import { quote, quoteSupport, supportRanks } from "../store/store.quote.ts";
import { connectionClient, stripeFailure } from "../stripe-connections/stripe-connections.service.ts";
import { scheduledChangeOf, settleChange } from "../stripe-events/stripe-events.changes.ts";
import { itemsOf } from "../stripe-events/stripe-events.facts.ts";
import { requestSync } from "../subscriptions/subscriptions.service.ts";
import {
  limitPortalChanges,
  managedLicense,
  offeredLimitAddons,
  type PortalRequest,
  storeScopeOf,
} from "./portal.service.ts";

export interface ChangeInput {
  storePlanId?: string | undefined;
  features?: string[] | undefined;
  interval?: Interval | undefined;
  instances?: number | undefined;
  addons?: { addonId: string; units: number }[] | undefined;
  supportLevel?: string | undefined;
}

type Managed = Awaited<ReturnType<typeof managedLicense>>;
type Item = StripeSubscription["items"]["data"][number];

const CHANGEABLE: readonly string[] = ["active", "trialing"];

interface Priced {
  amount: number;
  currency: string;
  months: number;
  discountPercent: number;
  unitAmount: number;
  supportAmount: number;
}

const sameTerms = () => new AppError("invalid_terms", defineMessage("the change keeps the same terms"));

async function liveSubscriptionOf(deps: Deps, license: LicenseRow, kind: "license" | "support") {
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
    .where(
      and(
        eq(subscriptions.vendorId, license.vendorId),
        eq(subscriptions.productId, license.productId),
        eq(subscriptions.mode, license.mode),
        eq(subscriptions.licenseId, license.id),
        eq(subscriptions.kind, kind),
        inArray(subscriptions.status, [...CHANGEABLE] as ("active" | "trialing")[]),
      ),
    )
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  if (!row || row.subscription.cancelAtPeriodEnd || row.connection.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("only an active subscription that renews can change"));
  }
  return row;
}

function directionOf(ups: boolean[], downs: boolean[]): "up" | "down" {
  const isUp = ups.some(Boolean);
  const isDown = downs.some(Boolean);
  if (isUp && isDown) {
    throw new AppError(
      "mixed_change",
      defineMessage("raise and lower in separate changes: upgrades are charged now, downgrades apply next period"),
    );
  }
  if (!isUp && !isDown) {
    throw sameTerms();
  }
  return isUp ? "up" : "down";
}

async function supportProductOf(
  client: ReturnType<Deps["stripe"]["client"]>,
  managed: Managed,
  target: { subscription: StripeSubscription; item: Item | null; level: string; isKept: boolean },
) {
  if (target.item && target.isKept) {
    return target.item.price.product.id;
  }
  const created = await client
    .createProduct(
      { name: `${managed.row.product.name}: ${target.level}`, metadata: { item: "support", level: target.level } },
      `support-product:${target.subscription.id}:${target.level}`,
    )
    .catch((error: unknown) => {
      throw stripeFailure(error);
    });
  return created.id;
}

async function supportChange(deps: Deps, managed: Managed, input: ChangeInput) {
  const { license, commercial } = managed.row;
  const isOther = [input.storePlanId, input.features, input.interval, input.instances, input.addons].some(
    (value) => value !== undefined,
  );
  if (isOther) {
    throw new AppError("invalid_terms", defineMessage("only the support level of a perpetual license changes"));
  }
  const scope = storeScopeOf(managed.row);
  if (input.supportLevel === undefined || input.supportLevel === commercial.supportLevelKey) {
    throw sameTerms();
  }
  if (input.supportLevel === (await baseSupportLevel(deps.db, scope))) {
    throw new AppError(
      "invalid_terms",
      defineMessage("to stop support, cancel it in the billing portal; it ends with the paid period"),
    );
  }
  const priced = await quoteSupport(deps.db, scope, license.planId, input.supportLevel);
  const ranks = await supportRanks(deps.db, scope);
  const rank = (key: string) => ranks.get(key) ?? 0;
  const direction = directionOf(
    [rank(priced.supportLevel) > rank(commercial.supportLevelKey)],
    [rank(priced.supportLevel) < rank(commercial.supportLevelKey)],
  );
  const instances = managed.row.maxActivations ?? managed.row.plan.maxActivations;
  const change: ChangeTerms = {
    subscriptionKind: "support",
    direction,
    planId: license.planId,
    storePlanId: commercial.storePlanId,
    featuresAdd: [],
    instances,
    previousInstances: instances,
    interval: commercial.interval,
    limits: commercial.addons.limit ?? {},
    supportLevel: priced.supportLevel,
    supportAmount: priced.supportAmount,
    priceAmount: commercial.priceAmount ?? 0,
  };
  return { change, priced, isShorter: false };
}

async function presetFeatures(deps: Deps, scope: StoreScope, storePlanId: string | undefined) {
  if (storePlanId === undefined) {
    return null;
  }
  const [row] = await deps.db
    .select({ features: storePlans.features })
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.id, storePlanId),
      ),
    );
  return row?.features ?? null;
}

export async function offlineCheck(deps: Deps, managed: Managed, planId: string) {
  const license = managed.row.license;
  const [offline] = await deps.db
    .select({ n: count() })
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.productId, license.productId),
        eq(activations.mode, license.mode),
        eq(activations.licenseId, license.id),
        eq(activations.status, "active"),
        eq(activations.isOffline, true),
      ),
    );
  const hasOffline = (offline?.n ?? 0) > 0;
  if (!hasOffline) {
    return false;
  }
  const scope = storeScopeOf(managed.row);
  const [terms] = await deps.db
    .select({ allowsOffline: planStoreTerms.allowsOffline })
    .from(planStoreTerms)
    .where(
      and(
        eq(planStoreTerms.vendorId, scope.vendorId),
        eq(planStoreTerms.productId, scope.productId),
        eq(planStoreTerms.mode, scope.mode),
        eq(planStoreTerms.planId, planId),
      ),
    );
  if (!terms?.allowsOffline) {
    throw new AppError(
      "offline_not_included",
      defineMessage("the new plan does not include activation without network"),
    );
  }
  return true;
}

export async function addonLines(
  deps: Deps,
  scope: StoreScope,
  input: ChangeInput["addons"],
  current: Record<string, number>,
) {
  const offered = await offeredLimitAddons(deps, scope);
  const notOffered = () =>
    new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
  const limits: Record<string, number> = input ? {} : current;
  for (const line of input ?? []) {
    const key = offered.find((addon) => addon.id === line.addonId)?.limitKey;
    if (!key) {
      throw notOffered();
    }
    limits[key] = line.units;
  }
  const lines = Object.entries(limits).map(([key, units]) => {
    const addon = offered.find((candidate) => candidate.limitKey === key);
    if (!addon) {
      throw notOffered();
    }
    return { addonId: addon.id, units };
  });
  return { limits, lines };
}

async function assertPlaces(deps: Deps, license: LicenseRow, instances: number) {
  await deps.db.transaction(async (tx) => {
    const rules = await placeRules(tx, license);
    const taken = await placesTaken(tx, license, { instanceJkt: "", holdsPlace: rules.holdsPlace, now: deps.now() });
    if (instances < taken) {
      throw new AppError(
        "too_many_activations",
        defineMessage(
          "Deactivate an instance first; one deactivated in the portal keeps its place until its license document expires",
        ),
      );
    }
  });
}

async function licenseChange(deps: Deps, managed: Managed, input: ChangeInput, licenseItem: Item) {
  const { license, commercial } = managed.row;
  const scope = storeScopeOf(managed.row);
  const currentInterval = commercial.interval;
  if (currentInterval === null) {
    throw new AppError("invalid_transition", defineMessage("only an active subscription that renews can change"));
  }
  const current = {
    storePlanId: commercial.storePlanId ?? undefined,
    features: commercial.storePlanId === null ? (await overridesFor(deps.db, license)).featuresAdd : undefined,
    instances: managed.row.maxActivations ?? managed.row.plan.maxActivations,
    limits: commercial.addons.limit ?? {},
  };
  const storePlanId = input.storePlanId ?? (input.features === undefined ? current.storePlanId : undefined);
  const features = storePlanId === undefined ? (input.features ?? current.features) : undefined;
  const isPlanChange = storePlanId !== current.storePlanId;
  const plan = await planOf(deps.db, scope, { storePlanId });
  const { limits, lines } = await addonLines(deps, scope, input.addons, current.limits);
  const next = {
    storePlanId,
    features,
    interval: input.interval ?? currentInterval,
    instances: input.instances ?? current.instances,
    addons: lines,
    supportLevel: input.supportLevel ?? (isPlanChange ? undefined : commercial.supportLevelKey),
    offline: await offlineCheck(deps, managed, plan.id),
  };
  const priced = await quote(deps.db, scope, next);
  if (priced.kind !== "subscription") {
    throw new AppError("invalid_terms", defineMessage("a subscription changes to another subscription"));
  }
  const ranks = await supportRanks(deps.db, scope);
  const rank = (key: string | null) => ranks.get(key ?? "") ?? 0;
  const currentMonths = INTERVAL_MONTHS[currentInterval];
  const currentPerInstance = (licenseItem.price.unit_amount ?? 0) / currentMonths;
  const nextFeatures = new Set(features ?? []);
  const currentFeatures = new Set(current.features ?? []);
  const keys = new Set([...Object.keys(limits), ...Object.keys(current.limits)]);
  const units = (map: Record<string, number>, key: string) => map[key] ?? 0;
  const isFeatureChange = !isPlanChange && features !== undefined;
  const direction = directionOf(
    [
      isPlanChange && priced.perInstance >= currentPerInstance,
      isFeatureChange && [...nextFeatures].some((feature) => !currentFeatures.has(feature)),
      next.instances > current.instances,
      priced.months > currentMonths,
      [...keys].some((key) => units(limits, key) > units(current.limits, key)),
      rank(priced.supportLevel) > rank(commercial.supportLevelKey),
    ],
    [
      isPlanChange && priced.perInstance < currentPerInstance,
      isFeatureChange && [...currentFeatures].some((feature) => !nextFeatures.has(feature)),
      next.instances < current.instances,
      priced.months < currentMonths,
      [...keys].some((key) => units(limits, key) < units(current.limits, key)),
      rank(priced.supportLevel) < rank(commercial.supportLevelKey),
    ],
  );
  await assertPlaces(deps, license, next.instances);
  const change: ChangeTerms = {
    subscriptionKind: "license",
    direction,
    planId: plan.id,
    storePlanId: storePlanId ?? null,
    featuresAdd: features ?? (await presetFeatures(deps, scope, storePlanId)) ?? [],
    instances: next.instances,
    previousInstances: current.instances,
    interval: next.interval,
    limits,
    supportLevel: priced.supportLevel ?? commercial.supportLevelKey,
    supportAmount: priced.supportAmount,
    priceAmount: priced.amount - priced.supportAmount,
  };
  return { change, priced, isShorter: priced.months < currentMonths };
}

async function prepareChange(deps: Deps, request: PortalRequest, licenseId: string, input: ChangeInput) {
  const managed = await managedLicense(deps, request, licenseId);
  const { license, commercial } = managed.row;
  const isChangeable = license.term === "subscription" || license.term === "perpetual";
  if (commercial.channel !== "store" || license.status !== "active" || !isChangeable) {
    throw new AppError(
      "invalid_transition",
      defineMessage("only an active license bought in the store can change here"),
    );
  }
  await limitPortalChanges(deps, managed.buyer);
  const kind = license.term === "perpetual" ? "support" : "license";
  const live = await liveSubscriptionOf(deps, license, kind);
  if (await scheduledChangeOf(deps.db, license, license.id)) {
    throw new AppError(
      "change_in_progress",
      defineMessage("a change of this license is scheduled for the end of the period"),
    );
  }
  const client = await connectionClient(deps, live.connection);
  const subscription = await client.retrieveSubscription(live.subscription.stripeSubscriptionId).catch((error) => {
    throw stripeFailure(error);
  });
  const items = itemsOf(subscription);
  const anchor = kind === "license" ? items.license : items.support;
  if (!anchor) {
    throw new AppError("invalid_transition", defineMessage("only an active subscription that renews can change"));
  }
  const planned =
    kind === "support" ? await supportChange(deps, managed, input) : await licenseChange(deps, managed, input, anchor);
  const { change, priced } = planned as { change: ChangeTerms; priced: Priced };
  const currency = priced.currency.toLowerCase();
  const recurring = { interval: "month", interval_count: priced.months };
  const supportProduct =
    priced.supportAmount > 0
      ? await supportProductOf(client, managed, {
          subscription,
          item: items.support,
          level: change.supportLevel,
          isKept: change.supportLevel === commercial.supportLevelKey,
        })
      : null;
  const licenseLines =
    kind === "license" && items.license
      ? [
          {
            id: items.license.id,
            quantity: change.instances,
            price_data: {
              currency,
              unit_amount: priced.unitAmount,
              product: items.license.price.product.id,
              recurring,
            },
          },
        ]
      : [];
  const removedSupport = items.support ? [{ id: items.support.id, deleted: true }] : [];
  const supportLines =
    supportProduct === null
      ? removedSupport
      : [
          {
            ...(items.support ? { id: items.support.id } : {}),
            quantity: 1,
            price_data: { currency, unit_amount: priced.supportAmount, product: supportProduct, recurring },
          },
        ];
  const meterLines =
    kind === "license" && change.interval !== commercial.interval
      ? await meterLinesForInterval(deps, live.connection, items.meters, {
          currency,
          months: priced.months,
          discountPercent: priced.discountPercent,
        })
      : [];
  const periodEnd = new Date(anchor.current_period_end * 1000);
  const isUp = change.direction === "up";
  const params: FormParams = {
    items: [...licenseLines, ...supportLines, ...meterLines],
    proration_behavior: isUp ? "always_invoice" : "none",
    ...(planned.isShorter ? { trial_end: anchor.current_period_end } : {}),
  };
  return { managed, live, client, subscription, change, priced, params, periodEnd };
}

type PreparedChange = Awaited<ReturnType<typeof prepareChange>>;

async function amountDueNow(prepared: PreparedChange): Promise<number> {
  if (prepared.change.direction !== "up") {
    return 0;
  }
  const preview = await prepared.client
    .previewInvoice({
      customer: prepared.subscription.customer,
      subscription: prepared.subscription.id,
      subscription_details: { items: prepared.params.items, proration_behavior: "always_invoice" },
    })
    .catch((error: unknown) => {
      throw stripeFailure(error);
    });
  return preview.amount_due;
}

export async function previewChange(deps: Deps, request: PortalRequest, licenseId: string, input: ChangeInput) {
  const prepared = await prepareChange(deps, request, licenseId, input);
  const { change, priced } = prepared;
  const isUp = change.direction === "up";
  const dueNow = await amountDueNow(prepared);
  const now = deps.now();
  const isRestart = isUp && change.interval !== prepared.managed.row.commercial.interval;
  return {
    direction: change.direction,
    amountDueNow: dueNow,
    newIntervalAmount: priced.amount,
    currency: priced.currency,
    effectiveAt: (isUp ? now : prepared.periodEnd).toISOString(),
    nextRenewalAt: (isRestart ? monthsBefore(now, -priced.months) : prepared.periodEnd).toISOString(),
  };
}

function orderView(order: typeof orders.$inferSelect) {
  return {
    id: order.id,
    kind: order.kind,
    status: order.status,
    amount: order.amount,
    currency: order.currency,
    licenseId: order.licenseId,
    effectiveAt: order.effectiveAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
  };
}

export async function changeSubscription(deps: Deps, request: PortalRequest, licenseId: string, input: ChangeInput) {
  const prepared = await prepareChange(deps, request, licenseId, input);
  const { managed, live, change, priced, subscription } = prepared;
  const license = managed.row.license;
  const scope = storeScopeOf(managed.row);
  const minutes = await instanceSetting(deps.db, "portal.changeAnswerMinutes");
  const charged = await amountDueNow(prepared);
  const order = await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [locked] = await tx
      .select({ revision: licenses.revision })
      .from(licenses)
      .where(
        and(
          eq(licenses.vendorId, license.vendorId),
          eq(licenses.productId, license.productId),
          eq(licenses.mode, license.mode),
          eq(licenses.id, license.id),
        ),
      )
      .for("update");
    if (locked?.revision !== license.revision) {
      throw new AppError("change_in_progress", defineMessage("the license changed meanwhile; review the change again"));
    }
    const terms: ChangeOrderTerms = {
      request: { ...input },
      expiresAt: addMinutes(now, minutes).toISOString(),
      change,
      periodAmount: priced.amount,
    };
    return insertLicenseOrder(
      tx,
      scope,
      {
        id: newId("ord_", now),
        kind: "change",
        storeCustomerId: managed.buyer.id,
        license,
        storePlanId: change.storePlanId,
        terms: terms as unknown as Record<string, unknown>,
        amount: charged,
        currency: priced.currency,
        stripeConnectionId: live.connection.id,
        stripeSubscriptionId: subscription.id,
        effectiveAt: change.direction === "down" ? prepared.periodEnd : null,
      },
      now,
    );
  });
  const isUp = change.direction === "up";
  try {
    await prepared.client.updateSubscription(
      subscription.id,
      {
        ...prepared.params,
        metadata: { orderId: order.id },
        ...(isUp ? { payment_behavior: "error_if_incomplete" } : {}),
      },
      order.id,
    );
  } catch (error) {
    const isRejected = error instanceof StripeApiError && error.status >= 400 && error.status < 500;
    if (!isRejected) {
      await deps.db.transaction((tx) => requestSync(tx, live.connection, subscription.id, deps.now()));
      throw stripeFailure(error);
    }
    await failOrder(deps, managed.buyer, order);
    if (error.status === 402) {
      throw new AppError("payment_failed", defineMessage("the card was declined; nothing changed"));
    }
    throw stripeFailure(error);
  }
  const settled = await deps.db.transaction(async (tx) => {
    const now = deps.now();
    await requestSync(tx, live.connection, subscription.id, now);
    return settleChange(tx, order.id, { type: "store_customer", id: managed.buyer.id }, now);
  });
  return orderView(settled ?? order);
}
