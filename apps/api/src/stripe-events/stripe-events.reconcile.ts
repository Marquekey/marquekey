import { orders } from "@marquekey/db/orders";
import { stripeConnections } from "@marquekey/db/stripe";
import { addMinutes } from "@marquekey/platform/time";
import { and, asc, eq, gt, isNotNull, ne, or, sql } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import type { ConnectionRow } from "../stripe-connections/stripe-connections.service.ts";
import { lockOrder, markMismatch, type OrderRow } from "./stripe-events.fulfillment.ts";
import { settleSession } from "./stripe-events.service.ts";

const sessionExpiresAt = sql`coalesce(${orders.terms} #>> '{checkout,expiresAt}', ${orders.terms} ->> 'expiresAt')::timestamptz`;

async function markDisconnected(deps: Deps, order: OrderRow, connection: ConnectionRow) {
  await deps.db.transaction(async (tx) => {
    const locked = await lockOrder(tx, connection, { id: order.id }, connection.id);
    if (locked?.status === "pending") {
      await markMismatch(tx, locked, "stripe_disconnected", null, deps.now());
    }
  });
}

async function clearUnconfirmedExpiry(deps: Deps, order: OrderRow) {
  await deps.db
    .update(orders)
    .set({ terms: sql`${orders.terms} - 'unconfirmedExpiry'` })
    .where(and(eq(orders.vendorId, order.vendorId), eq(orders.id, order.id)));
}

async function reconcileOrder(deps: Deps, order: OrderRow, connection: ConnectionRow) {
  const sessionId = order.stripeCheckoutSessionId;
  if (sessionId !== null && connection.status !== "disconnected") {
    await settleSession(deps, connection, sessionId);
  }
  if (sessionId !== null && connection.status === "disconnected" && order.status === "pending") {
    await markDisconnected(deps, order, connection);
  }
  if (order.status === "expired") {
    await clearUnconfirmedExpiry(deps, order);
  }
}

export async function reconcileOrders(deps: Deps): Promise<number> {
  const settings = await readSettings(deps.db, ["orders.reconcileAfterMinutes", "licenses.jobBatchSize"]);
  const cutoff = addMinutes(deps.now(), -settings["orders.reconcileAfterMinutes"]);
  let handled = 0;
  let after = "";
  for (;;) {
    const rows = await deps.db
      .select({ order: orders, connection: stripeConnections })
      .from(orders)
      .innerJoin(
        stripeConnections,
        and(
          eq(stripeConnections.vendorId, orders.vendorId),
          eq(stripeConnections.mode, orders.mode),
          eq(stripeConnections.id, orders.stripeConnectionId),
        ),
      )
      .where(
        and(
          or(
            eq(orders.status, "pending"),
            and(eq(orders.status, "expired"), sql`${orders.terms} ->> 'unconfirmedExpiry' = 'true'`),
          ),
          ne(orders.kind, "change"),
          isNotNull(orders.stripeCheckoutSessionId),
          sql`${sessionExpiresAt} < ${cutoff.toISOString()}::timestamptz`,
          gt(orders.id, after),
        ),
      )
      .orderBy(asc(orders.id))
      .limit(settings["licenses.jobBatchSize"]);
    for (const { order, connection } of rows) {
      try {
        await reconcileOrder(deps, order, connection);
      } catch (error) {
        deps.log("orders.reconcile_failed", { orderId: order.id, ...failureOf(error) });
      }
      handled += 1;
    }
    const last = rows.at(-1);
    if (!last || rows.length < settings["licenses.jobBatchSize"]) {
      return handled;
    }
    after = last.order.id;
  }
}
