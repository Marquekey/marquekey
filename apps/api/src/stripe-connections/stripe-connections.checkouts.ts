import type { Db, Tx } from "@marquekey/db";
import { orders } from "@marquekey/db/orders";
import { and, eq, isNotNull } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor } from "../infra/context.ts";
import { StripeApiError, type StripeClient } from "../infra/stripe.ts";
import { stripeFailure } from "./stripe-connections.service.ts";

type OrderRow = typeof orders.$inferSelect;

export async function expireSession(client: StripeClient, sessionId: string): Promise<"expired" | "paid"> {
  try {
    await client.expireCheckoutSession(sessionId, `${sessionId}:expire`);
    return "expired";
  } catch (error) {
    if (!(error instanceof StripeApiError) || error.status >= 500 || error.status === 0) {
      throw stripeFailure(error);
    }
    const session = await client.retrieveCheckoutSession(sessionId).catch((failure: unknown) => {
      throw stripeFailure(failure);
    });
    if (session.status === "complete") {
      return "paid";
    }
    if (session.status !== "expired") {
      throw stripeFailure(error);
    }
    return "expired";
  }
}

export async function expireOrder(tx: Tx, actor: Actor, order: OrderRow, at: Date) {
  await tx
    .update(orders)
    .set({ status: "expired", updatedAt: at })
    .where(and(eq(orders.id, order.id), eq(orders.status, "pending")));
  await recordEvent(tx, actor, {
    action: "order.expired",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId: order.licenseId,
    resellerId: order.resellerId,
    at,
    data: { orderId: order.id },
  });
}

export async function closeOpenCheckouts(
  db: Db,
  client: StripeClient,
  connection: { vendorId: string; mode: string; id: string },
) {
  const pending = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, connection.vendorId),
        eq(orders.mode, connection.mode),
        eq(orders.stripeConnectionId, connection.id),
        eq(orders.status, "pending"),
        isNotNull(orders.stripeCheckoutSessionId),
      ),
    )
    .orderBy(orders.id);
  const expired: OrderRow[] = [];
  const paid: OrderRow[] = [];
  for (const order of pending) {
    const closed = await expireSession(client, order.stripeCheckoutSessionId ?? "");
    (closed === "paid" ? paid : expired).push(order);
  }
  return { expired, paid };
}
