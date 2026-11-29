import type { Tx } from "@marquekey/db";
import { orders } from "@marquekey/db/orders";
import { paymentLinks } from "@marquekey/db/payment-links";
import { stripeConnections } from "@marquekey/db/stripe";
import { REFUNDED_MISMATCHES } from "@marquekey/platform/orders/orders.notices";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { StripeApiError, type StripeClient } from "../infra/stripe.ts";
import type { PaymentLinkRow } from "../payment-links/payment-links.service.ts";
import { linkTermsOf } from "../payment-links/payment-links.terms.ts";
import { noticeLinkPaid } from "../payment-links/payment-links.vendor-notices.ts";
import { connectionClient } from "../stripe-connections/stripe-connections.service.ts";
import type { PaymentFacts } from "./stripe-events.facts.ts";
import { type EventResult, fulfillOrder, markMismatch, type OrderRow, SYSTEM } from "./stripe-events.fulfillment.ts";

export interface LinkOutcome {
  result: EventResult;
  after: (() => Promise<void>) | null;
}

const SETTLED_STATUSES = new Set(["pending", "expired"]);

export async function lockLink(tx: Tx, order: Pick<OrderRow, "vendorId" | "productId" | "mode" | "terms">) {
  const [row] = await tx
    .select()
    .from(paymentLinks)
    .where(
      and(
        eq(paymentLinks.vendorId, order.vendorId),
        eq(paymentLinks.productId, order.productId),
        eq(paymentLinks.mode, order.mode),
        eq(paymentLinks.id, linkTermsOf(order).link.id),
      ),
    )
    .for("update");
  return row ?? null;
}

async function markPaid(tx: Tx, order: OrderRow, link: PaymentLinkRow, at: Date) {
  const linkId = link.id;
  const [paid] = await tx.select({ licenseId: orders.licenseId }).from(orders).where(eq(orders.id, order.id));
  await tx
    .update(paymentLinks)
    .set({ status: "paid", orderId: order.id })
    .where(and(eq(paymentLinks.vendorId, order.vendorId), eq(paymentLinks.id, linkId)));
  await recordEvent(tx, SYSTEM, {
    action: "payment_link.paid",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId: paid?.licenseId ?? null,
    resellerId: order.resellerId,
    at,
    data: { paymentLinkId: linkId, orderId: order.id, amount: order.amount, currency: order.currency },
  });
  await noticeLinkPaid(tx, link, order.id, at);
}

async function refundDuplicate(deps: Deps, client: StripeClient, order: OrderRow, facts: PaymentFacts) {
  const subscription = facts.subscription;
  if (subscription !== null && subscription.status !== "canceled") {
    await client.cancelSubscription(subscription.id, `${subscription.id}:duplicate`);
  }
  let refundId: string | null = null;
  if (facts.paymentIntentId !== null) {
    refundId = await client
      .createRefund(
        { payment_intent: facts.paymentIntentId, reason: "duplicate", metadata: { orderId: order.id } },
        `${facts.paymentIntentId}:duplicate`,
      )
      .then(
        (refund) => refund.id,
        (error: unknown) => {
          if (error instanceof StripeApiError && error.code === "charge_already_refunded") {
            return "already_refunded";
          }
          throw error;
        },
      );
  }
  await deps.db
    .update(orders)
    .set({
      terms: sql`jsonb_set(${orders.terms}, '{duplicate,refundId}', to_jsonb(${refundId ?? "none"}::text))`,
      updatedAt: deps.now(),
    })
    .where(and(eq(orders.vendorId, order.vendorId), eq(orders.id, order.id)));
}

function refundLater(deps: Deps, client: StripeClient, order: OrderRow, facts: PaymentFacts) {
  return async () => {
    await refundDuplicate(deps, client, order, facts).catch((error: unknown) => {
      deps.log("paymentLinks.refund_failed", { orderId: order.id, ...failureOf(error) });
    });
  };
}

export async function completeLinkOrder(
  deps: Deps,
  client: StripeClient,
  tx: Tx,
  order: OrderRow,
  facts: PaymentFacts,
): Promise<LinkOutcome> {
  if (!SETTLED_STATUSES.has(order.status)) {
    return { result: "ignored", after: null };
  }
  const at = deps.now();
  const link = await lockLink(tx, order);
  const isDuplicate = !link || (link.status === "paid" && link.orderId !== order.id);
  if (isDuplicate || link.status === "canceled") {
    const marked = { ...order, terms: { ...order.terms, duplicate: { refundId: null } } };
    const result = await markMismatch(tx, marked, isDuplicate ? "duplicate_payment" : "link_canceled", facts, at);
    return { result: result.result, after: refundLater(deps, client, marked, facts) };
  }
  const fulfilled = await fulfillOrder(deps, tx, order, facts, { actor: SYSTEM, onIssueError: "mismatch" });
  if (fulfilled.result === "applied") {
    await markPaid(tx, order, link, at);
  }
  return { result: fulfilled.result, after: null };
}

export async function isPaidByAnother(tx: Tx, order: OrderRow): Promise<boolean> {
  const link = order.kind === "payment_link" ? await lockLink(tx, order) : null;
  return link?.status === "paid" && link.orderId !== order.id;
}

export async function markLinkPaid(tx: Tx, order: OrderRow, at: Date) {
  const link = order.kind === "payment_link" ? await lockLink(tx, order) : null;
  if (link && link.status !== "paid" && link.status !== "canceled") {
    await markPaid(tx, order, link, at);
  }
}

export async function retryDuplicateRefunds(deps: Deps) {
  const pending = await deps.db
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
        eq(orders.kind, "payment_link"),
        eq(orders.status, "mismatch"),
        inArray(orders.mismatchReason, [...REFUNDED_MISMATCHES]),
        isNull(sql`${orders.terms} #>> '{duplicate,refundId}'`),
      ),
    );
  for (const { order, connection } of pending) {
    const facts = (order.terms as { payment?: PaymentFacts }).payment;
    if (!facts) {
      continue;
    }
    try {
      const client = await connectionClient(deps, connection);
      await refundDuplicate(deps, client, order, facts);
    } catch (error) {
      deps.log("paymentLinks.refund_failed", { orderId: order.id, ...failureOf(error) });
    }
  }
}
