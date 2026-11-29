import { orders } from "@marquekey/db/orders";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import type { Actor, Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { expireOrder, expireSession } from "../stripe-connections/stripe-connections.checkouts.ts";
import { connectionClient } from "../stripe-connections/stripe-connections.service.ts";

const SYSTEM: Actor = { type: "system" };

function switchedOff() {
  return or(
    and(eq(orders.kind, "payment_link"), eq(storeSettings.paymentLinksEnabled, false)),
    and(ne(orders.kind, "payment_link"), eq(storeSettings.checkoutEnabled, false)),
  );
}

export async function expireSwitchedOffSessions(deps: Deps) {
  const pending = await deps.db
    .select({ order: orders, connection: stripeConnections })
    .from(orders)
    .innerJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, orders.vendorId),
        eq(storeSettings.productId, orders.productId),
        eq(storeSettings.mode, orders.mode),
      ),
    )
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
        eq(orders.status, "pending"),
        isNotNull(orders.stripeCheckoutSessionId),
        inArray(stripeConnections.status, ["active", "error"]),
        switchedOff(),
      ),
    );
  for (const { order, connection } of pending) {
    const sessionId = order.stripeCheckoutSessionId;
    if (sessionId === null) {
      continue;
    }
    try {
      const closed = await expireSession(await connectionClient(deps, connection), sessionId);
      if (closed === "expired") {
        await deps.db.transaction(async (tx) => {
          const [locked] = await tx
            .select({ status: orders.status })
            .from(orders)
            .where(and(eq(orders.vendorId, order.vendorId), eq(orders.id, order.id)))
            .for("update");
          if (locked?.status === "pending") {
            await expireOrder(tx, SYSTEM, order, deps.now());
          }
        });
      }
    } catch (error) {
      deps.log("orders.session_expire_failed", { orderId: order.id, ...failureOf(error) });
    }
  }
}
