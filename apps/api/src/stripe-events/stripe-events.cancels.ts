import { stripeConnections } from "@marquekey/db/stripe";
import { stripeCancellations } from "@marquekey/db/subscriptions";
import { addHours, addSeconds } from "@marquekey/platform/time";
import { and, asc, eq, isNull, lte, or } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { type ConnectionRow, connectionClient } from "../stripe-connections/stripe-connections.service.ts";
import { requestSync } from "../subscriptions/subscriptions.service.ts";
import { SYSTEM } from "./stripe-events.fulfillment.ts";
import { retryDelaySeconds } from "./stripe-events.sync.ts";

type CancelRow = typeof stripeCancellations.$inferSelect;

const ENDED_STATUSES = new Set(["canceled", "incomplete_expired"]);

async function claimNext(deps: Deps, maxMinutes: number) {
  return deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [row] = await tx
      .select({ cancel: stripeCancellations, connection: stripeConnections })
      .from(stripeCancellations)
      .innerJoin(
        stripeConnections,
        and(
          eq(stripeConnections.vendorId, stripeCancellations.vendorId),
          eq(stripeConnections.mode, stripeCancellations.mode),
          eq(stripeConnections.id, stripeCancellations.stripeConnectionId),
        ),
      )
      .where(or(isNull(stripeCancellations.retryAt), lte(stripeCancellations.retryAt, now)))
      .orderBy(asc(stripeCancellations.createdAt), asc(stripeCancellations.stripeSubscriptionId))
      .limit(1)
      .for("update", { of: stripeCancellations, skipLocked: true });
    if (!row) {
      return null;
    }
    await tx
      .update(stripeCancellations)
      .set({ retryAt: addSeconds(now, retryDelaySeconds(row.cancel.attempts, maxMinutes)) })
      .where(eq(stripeCancellations.stripeSubscriptionId, row.cancel.stripeSubscriptionId));
    return row;
  });
}

async function cancelOnStripe(deps: Deps, cancel: CancelRow, connection: ConnectionRow) {
  const client = await connectionClient(deps, connection);
  const subscription = await client.retrieveSubscription(cancel.stripeSubscriptionId);
  if (!ENDED_STATUSES.has(subscription.status)) {
    await client.cancelSubscription(
      cancel.stripeSubscriptionId,
      `${cancel.stripeSubscriptionId}:cancel:${cancel.attempts}`,
    );
  }
}

async function settle(deps: Deps, cancel: CancelRow, connection: ConnectionRow) {
  await deps.db.transaction(async (tx) => {
    await tx
      .delete(stripeCancellations)
      .where(eq(stripeCancellations.stripeSubscriptionId, cancel.stripeSubscriptionId));
    await requestSync(tx, connection, cancel.stripeSubscriptionId, deps.now());
  });
}

async function giveUp(deps: Deps, cancel: CancelRow, hours: number) {
  await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [row] = await tx
      .delete(stripeCancellations)
      .where(eq(stripeCancellations.stripeSubscriptionId, cancel.stripeSubscriptionId))
      .returning();
    if (!row) {
      return;
    }
    const data = {
      stripeSubscriptionId: row.stripeSubscriptionId,
      licenseId: row.licenseId,
      orderId: row.orderId,
      hours,
    };
    const [connection] = await tx
      .select({ resellerId: stripeConnections.resellerId })
      .from(stripeConnections)
      .where(
        and(
          eq(stripeConnections.vendorId, row.vendorId),
          eq(stripeConnections.mode, row.mode),
          eq(stripeConnections.id, row.stripeConnectionId),
        ),
      );
    const resellerId = connection?.resellerId ?? null;
    await recordEvent(tx, SYSTEM, {
      action: "subscription.cancel_failed",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      licenseId: row.licenseId,
      resellerId,
      at: now,
      data: { ...data, reason: row.reason },
    });
    await emitNotice(tx, {
      type: "subscription.cancel_failed",
      vendorId: row.vendorId,
      resellerId,
      mode: modeOf(row.mode),
      subject: { type: "subscription", ref: row.stripeSubscriptionId, name: row.stripeSubscriptionId },
      data,
      dedupeKey: `subscription.cancel_failed:${row.stripeSubscriptionId}`,
      at: now,
    });
  });
}

async function fail(deps: Deps, cancel: CancelRow, error: unknown, settings: { maxMinutes: number; hours: number }) {
  const now = deps.now();
  deps.log("subscriptions.cancel_failed", { stripeSubscriptionId: cancel.stripeSubscriptionId, ...failureOf(error) });
  const failingSince = cancel.failingSince ?? now;
  if (now >= addHours(failingSince, settings.hours)) {
    await giveUp(deps, cancel, settings.hours);
    return;
  }
  const attempts = cancel.attempts + 1;
  await deps.db
    .update(stripeCancellations)
    .set({
      attempts,
      failingSince,
      retryAt: addSeconds(now, retryDelaySeconds(attempts, settings.maxMinutes)),
    })
    .where(eq(stripeCancellations.stripeSubscriptionId, cancel.stripeSubscriptionId));
}

export async function runDueCancellations(deps: Deps): Promise<number> {
  const values = await readSettings(deps.db, ["subscriptions.syncRetryMaxMinutes", "subscriptions.syncGiveUpHours"]);
  const settings = {
    maxMinutes: values["subscriptions.syncRetryMaxMinutes"],
    hours: values["subscriptions.syncGiveUpHours"],
  };
  let handled = 0;
  for (let claimed = await claimNext(deps, settings.maxMinutes); claimed; ) {
    const { cancel, connection } = claimed;
    if (connection.status === "disconnected") {
      await giveUp(deps, cancel, 0);
    } else {
      try {
        await cancelOnStripe(deps, cancel, connection);
        await settle(deps, cancel, connection);
      } catch (error) {
        await fail(deps, cancel, error, settings);
      }
    }
    handled += 1;
    claimed = await claimNext(deps, settings.maxMinutes);
  }
  return handled;
}
