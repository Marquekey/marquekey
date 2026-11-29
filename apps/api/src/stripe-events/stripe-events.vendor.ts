import { type OrderStatus, orders } from "@marquekey/db/orders";
import { stripeConnections } from "@marquekey/db/stripe";
import { type SubscriptionStatus, subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { AppError, failureOf } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { type Reach, resellerReach, sellerReach } from "../infra/scope.ts";
import { connectionClient, stripeFailure } from "../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES, requestSync, sellerOf } from "../subscriptions/subscriptions.service.ts";
import { PaymentFacts } from "./stripe-events.facts.ts";
import { fulfillOrder, isRetryable, type OrderRow, termsOf } from "./stripe-events.fulfillment.ts";
import { isPaidByAnother, lockLink, markLinkPaid } from "./stripe-events.links.ts";
import { syncSubscription } from "./stripe-events.sync.ts";

const ORDER_NOT_FOUND = defineMessage("order not found");

function visibleOrders(principal: Principal, reach: Reach): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(orders.vendorId, principal.vendorId),
    eq(orders.mode, principal.mode),
    resellerReach(orders.resellerId, principal, reach),
    ids ? inArray(orders.productId, [...ids]) : undefined,
  );
}

function visibleSubscriptions(principal: Principal, reach: Reach): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(subscriptions.vendorId, principal.vendorId),
    eq(subscriptions.mode, principal.mode),
    sellerReach(subscriptions.resellerId, subscriptions.kind, principal, reach),
    ids ? inArray(subscriptions.productId, [...ids]) : undefined,
  );
}

function orderView(row: OrderRow) {
  return {
    id: row.id,
    productId: row.productId,
    kind: row.kind,
    status: row.status,
    mismatchReason: row.mismatchReason,
    isRetryable: isRetryable(row),
    customerId: row.customerId,
    licenseId: row.licenseId,
    amount: row.amount,
    currency: row.currency,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getOrder(deps: BaseDeps, principal: Principal, id: string) {
  const [order] = await deps.db
    .select()
    .from(orders)
    .where(and(visibleOrders(principal, "read"), eq(orders.id, id)));
  if (!order) {
    throw new AppError("not_found", ORDER_NOT_FOUND);
  }
  return orderView(order);
}

export async function getSubscription(deps: BaseDeps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(subscriptions)
    .where(and(visibleSubscriptions(principal, "read"), eq(subscriptions.id, id)));
  if (!row) {
    throw new AppError("not_found", defineMessage("subscription not found"));
  }
  return subscriptionView(row);
}

export async function retryOrder(deps: Deps, principal: Principal, id: string) {
  return deps.db.transaction(async (tx) => {
    const [seen] = await tx
      .select()
      .from(orders)
      .where(and(visibleOrders(principal, "write"), eq(orders.id, id)));
    if (seen?.kind === "payment_link") {
      await lockLink(tx, seen);
    }
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(visibleOrders(principal, "write"), eq(orders.id, id)))
      .for("update");
    if (!order) {
      throw new AppError("not_found", ORDER_NOT_FOUND);
    }
    const facts = PaymentFacts.safeParse(termsOf(order).payment);
    if (!isRetryable(order) || !facts.success || (await isPaidByAnother(tx, order))) {
      throw new AppError(
        "invalid_transition",
        defineMessage("only a paid order whose license could not be issued can be retried"),
      );
    }
    const fulfilled = await fulfillOrder(deps, tx, order, facts.data, {
      actor: principalActor(principal),
      onIssueError: "throw",
    });
    if (fulfilled.result === "applied") {
      await markLinkPaid(tx, order, deps.now());
    }
    const [updated] = await tx.select().from(orders).where(eq(orders.id, id));
    return orderView(updated as OrderRow);
  });
}

export async function syncNow(deps: Deps, principal: Principal, id: string) {
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(subscriptions)
      .where(and(visibleSubscriptions(principal, "write"), eq(subscriptions.id, id)))
      .for("update");
    if (!row) {
      throw new AppError("not_found", defineMessage("subscription not found"));
    }
    const at = deps.now();
    await requestSync(
      tx,
      { vendorId: row.vendorId, mode: row.mode, id: row.stripeConnectionId },
      row.stripeSubscriptionId,
      at,
    );
    return { id: row.id, status: row.status, syncRequestedAt: at.toISOString() };
  });
}

const SUBSCRIPTION_NOT_FOUND = defineMessage("subscription not found");

async function ownedSubscription(deps: BaseDeps, principal: Principal, id: string) {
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
    .where(and(visibleSubscriptions(principal, "write"), eq(subscriptions.id, id)));
  if (!row) {
    throw new AppError("not_found", SUBSCRIPTION_NOT_FOUND);
  }
  return row;
}

export async function cancelSubscription(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { atPeriodEnd: boolean },
) {
  const { subscription, connection } = await ownedSubscription(deps, principal, id);
  if (!LIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
    throw new AppError("invalid_transition", defineMessage("only a live subscription can be canceled"));
  }
  if (connection.status === "revoked" || connection.status === "disconnected") {
    throw new AppError(
      "store_not_configured",
      defineMessage("The Stripe connection of this subscription is not active"),
    );
  }
  const stripeId = subscription.stripeSubscriptionId;
  const client = await connectionClient(deps, connection);
  const canceled = input.atPeriodEnd
    ? client.updateSubscription(stripeId, { cancel_at_period_end: true }, `${subscription.id}:cancel-at-period-end`)
    : client.cancelSubscription(stripeId, `${subscription.id}:cancel`);
  await canceled.catch((error: unknown) => {
    throw stripeFailure(error);
  });
  await deps.db.transaction(async (tx) => {
    const at = deps.now();
    await recordForPrincipal(tx, principal, {
      action: "subscription.cancel_requested",
      vendorId: subscription.vendorId,
      productId: subscription.productId,
      mode: subscription.mode,
      licenseId: subscription.licenseId,
      resellerId: sellerOf(subscription),
      at,
      data: { subscriptionId: subscription.id, stripeSubscriptionId: stripeId, atPeriodEnd: input.atPeriodEnd },
    });
    await requestSync(tx, connection, stripeId, at);
  });
  await syncSubscription(deps, subscription.id).catch((error: unknown) => {
    deps.log("subscriptions.sync_failed", { subscriptionId: subscription.id, ...failureOf(error) });
  });
  const [updated] = await deps.db.select().from(subscriptions).where(eq(subscriptions.id, subscription.id));
  return subscriptionView(updated ?? subscription);
}

const ORDERS_ORDER: Keyset = { sort: orders.createdAt, id: orders.id, direction: "desc" };
const SUBSCRIPTIONS_ORDER: Keyset = { sort: subscriptions.createdAt, id: subscriptions.id, direction: "desc" };

interface ListRequest<Status extends string> extends PageRequest {
  productId?: string | undefined;
  status?: Status | undefined;
  customerId?: string | undefined;
  licenseId?: string | undefined;
}

export async function listOrders(deps: BaseDeps, principal: Principal, request: ListRequest<OrderStatus>) {
  const window = await pageWindow(deps.db, request, "ord_");
  const rows = await deps.db
    .select()
    .from(orders)
    .where(
      and(
        visibleOrders(principal, "read"),
        request.productId === undefined ? undefined : eq(orders.productId, request.productId),
        request.status === undefined ? undefined : eq(orders.status, request.status),
        request.customerId === undefined ? undefined : eq(orders.customerId, request.customerId),
        request.licenseId === undefined ? undefined : eq(orders.licenseId, request.licenseId),
        afterPosition(window, ORDERS_ORDER),
      ),
    )
    .orderBy(...orderOf(ORDERS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), orderView);
}

function subscriptionView(row: typeof subscriptions.$inferSelect) {
  return {
    id: row.id,
    productId: row.productId,
    licenseId: row.licenseId,
    kind: row.kind,
    status: row.status,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    lastPaymentError: row.lastPaymentError,
    lastPaymentFailedAt: row.lastPaymentFailedAt?.toISOString() ?? null,
    syncedAt: row.syncedAt?.toISOString() ?? null,
    isSynced: row.syncFailingSince === null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listSubscriptions(
  deps: BaseDeps,
  principal: Principal,
  request: ListRequest<SubscriptionStatus>,
) {
  const window = await pageWindow(deps.db, request, "sub_");
  const rows = await deps.db
    .select()
    .from(subscriptions)
    .where(
      and(
        visibleSubscriptions(principal, "read"),
        request.productId === undefined ? undefined : eq(subscriptions.productId, request.productId),
        request.status === undefined ? undefined : eq(subscriptions.status, request.status),
        request.licenseId === undefined ? undefined : eq(subscriptions.licenseId, request.licenseId),
        afterPosition(window, SUBSCRIPTIONS_ORDER),
      ),
    )
    .orderBy(...orderOf(SUBSCRIPTIONS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), subscriptionView);
}
