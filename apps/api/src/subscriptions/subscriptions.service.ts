import { stripeConnections } from "@marquekey/db/stripe";
import { type SubscriptionStatus, subscriptions } from "@marquekey/db/subscriptions";
import { and, asc, eq, exists, inArray, lte, ne, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Tx } from "../infra/context.ts";

export const LIVE_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["active", "past_due", "trialing", "unpaid"];

export const SYNC_CHANNEL = "subscriptions_sync";

interface ConnectionRef {
  vendorId: string;
  mode: string;
  id: string;
}

export interface LiveSubscription {
  id: string;
  productId: string;
  licenseId: string | null;
  resellerId: string | null;
  kind: string;
  stripeSubscriptionId: string;
  status: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export function sellerOf(row: { kind: string; resellerId: string | null }): string | null {
  return row.kind === "reseller" ? null : row.resellerId;
}

export async function liveSubscriptionsOf(
  db: BaseDeps["db"],
  connection: ConnectionRef,
  resellerId?: string,
): Promise<LiveSubscription[]> {
  return db
    .select({
      id: subscriptions.id,
      productId: subscriptions.productId,
      licenseId: subscriptions.licenseId,
      resellerId: subscriptions.resellerId,
      kind: subscriptions.kind,
      stripeSubscriptionId: subscriptions.stripeSubscriptionId,
      status: subscriptions.status,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
      cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
    })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, connection.vendorId),
        eq(subscriptions.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
        resellerId === undefined ? undefined : eq(subscriptions.resellerId, resellerId),
      ),
    )
    .orderBy(asc(subscriptions.currentPeriodEnd), asc(subscriptions.id));
}

export async function markCancelAtPeriodEnd(
  tx: Tx,
  actor: Actor,
  connection: ConnectionRef,
  canceled: readonly LiveSubscription[],
  at: Date,
  reason: "vendor_deletion" | "reseller_ended" = "vendor_deletion",
): Promise<void> {
  for (const subscription of canceled) {
    await tx
      .update(subscriptions)
      .set({ cancelAtPeriodEnd: true, updatedAt: at })
      .where(and(eq(subscriptions.vendorId, connection.vendorId), eq(subscriptions.id, subscription.id)));
    await recordEvent(tx, actor, {
      action: "subscription.cancel_requested",
      vendorId: connection.vendorId,
      productId: subscription.productId,
      mode: connection.mode,
      licenseId: subscription.licenseId,
      resellerId: sellerOf(subscription),
      at,
      data: {
        subscriptionId: subscription.id,
        stripeSubscriptionId: subscription.stripeSubscriptionId,
        atPeriodEnd: true,
        reason,
        orderId: null,
      },
    });
  }
}

export async function cancelSubscriptionsOfConnection(
  tx: Tx,
  actor: Actor,
  connection: ConnectionRef,
  at: Date,
): Promise<string[]> {
  const canceled = await tx
    .update(subscriptions)
    .set({ status: "canceled", cancelAtPeriodEnd: true, updatedAt: at })
    .where(
      and(
        eq(subscriptions.vendorId, connection.vendorId),
        eq(subscriptions.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      ),
    )
    .returning();
  for (const row of canceled) {
    await recordEvent(tx, actor, {
      action: "subscription.canceled",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      licenseId: row.licenseId,
      resellerId: sellerOf(row),
      at,
      data: {
        subscriptionId: row.id,
        reason: "stripe_disconnected",
        endsAt: row.currentPeriodEnd?.toISOString() ?? null,
      },
    });
  }
  return canceled.map((row) => row.id).sort();
}

async function markForSync(tx: Tx, where: ReturnType<typeof and>, at: Date): Promise<string[]> {
  const marked = await tx
    .update(subscriptions)
    .set({ syncRequestedAt: at, syncRetryAt: null })
    .where(where)
    .returning({ id: subscriptions.id });
  if (marked.length > 0) {
    await tx.execute(sql`select pg_notify(${SYNC_CHANNEL}, '')`);
  }
  return marked.map((row) => row.id);
}

export async function requestSync(
  tx: Tx,
  connection: ConnectionRef,
  stripeSubscriptionId: string,
  at: Date,
): Promise<boolean> {
  const marked = await markForSync(
    tx,
    and(
      eq(subscriptions.vendorId, connection.vendorId),
      eq(subscriptions.mode, connection.mode),
      eq(subscriptions.stripeConnectionId, connection.id),
      eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId),
    ),
    at,
  );
  return marked.length > 0;
}

export async function requestSyncOfConnection(tx: Tx, connection: ConnectionRef, at: Date): Promise<string[]> {
  return markForSync(
    tx,
    and(
      eq(subscriptions.vendorId, connection.vendorId),
      eq(subscriptions.mode, connection.mode),
      eq(subscriptions.stripeConnectionId, connection.id),
      inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
    ),
    at,
  );
}

export function onAttachedConnection(db: Pick<Tx, "select">) {
  return exists(
    db
      .select({ id: stripeConnections.id })
      .from(stripeConnections)
      .where(
        and(
          eq(stripeConnections.vendorId, subscriptions.vendorId),
          eq(stripeConnections.mode, subscriptions.mode),
          eq(stripeConnections.id, subscriptions.stripeConnectionId),
          ne(stripeConnections.status, "disconnected"),
        ),
      ),
  );
}

export async function requestSyncOfDue(tx: Tx, at: Date): Promise<string[]> {
  return markForSync(
    tx,
    and(
      inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      onAttachedConnection(tx),
      or(lte(subscriptions.currentPeriodEnd, at), inArray(subscriptions.status, ["past_due", "unpaid"])),
    ),
    at,
  );
}
