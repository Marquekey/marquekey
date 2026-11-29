import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { stripeConnections, stripeEvents } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { customerName } from "../customers/customers.service.ts";
import { closeRenewalPeriods } from "../enterprise/metering/metering.close.ts";
import type { Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import {
  type StripeClient,
  type StripeEventPayload,
  type StripeInvoice,
  type StripeSession,
  type StripeSubscription,
  verifyWebhookSignature,
} from "../infra/stripe.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import {
  type ConnectionRow,
  connectionClient,
  connectionSecretAad,
  connectPlatformOf,
  revokeStripeConnection,
} from "../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES, requestSync, sellerOf } from "../subscriptions/subscriptions.service.ts";
import { recordUsageInvoiceProblem } from "../usage/usage.anomalies.ts";
import { followSubscriptionPeriod, markRenewalInvoice, skipSubscriptionPeriods } from "../usage/usage.periods.ts";
import {
  applyChargeEvent,
  CHARGE_EVENTS,
  isSubscriptionEnding,
  liveSubscriptionKind,
  OrderNotReady,
  readChargeEvent,
} from "./stripe-events.charges.ts";
import {
  licenseItemOf,
  type PaymentFacts,
  readPaymentFacts,
  subscriptionFacts,
  usagePeriodOf,
} from "./stripe-events.facts.ts";
import {
  type EventResult,
  fulfillOrder,
  lockOrder,
  markMismatch,
  type OrderRow,
  SYSTEM,
} from "./stripe-events.fulfillment.ts";
import { completeLinkOrder, lockLink } from "./stripe-events.links.ts";

const INVOICE_EVENTS = new Set(["invoice.paid", "invoice.payment_failed", "invoice.payment_action_required"]);
const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);
const DEAUTHORIZED = "account.application.deauthorized";
const RENEWAL_INVOICE = "invoice.created";
const SUBSCRIPTION_DELETED = "customer.subscription.deleted";
const RENEWAL_REASON = "subscription_cycle";

interface Outcome {
  result: EventResult;
  after: (() => Promise<void>) | null;
}

type Apply = (tx: Tx) => Promise<Outcome>;

const done = (result: EventResult): Outcome => ({ result, after: null });

function invalidSignature() {
  return new AppError("invalid_webhook_signature", defineMessage("the Stripe signature does not match"));
}

function orderIdOf(session: StripeSession): string | null {
  return session.metadata.orderId ?? session.client_reference_id;
}

async function cancelForDispute(client: StripeClient, facts: PaymentFacts) {
  const subscription = facts.subscription;
  const isLive = subscription !== null && subscription.status !== "canceled" && !subscription.cancelAtPeriodEnd;
  if (facts.charge?.disputed && isLive) {
    await client.updateSubscription(
      subscription.id,
      { cancel_at_period_end: true },
      `${subscription.id}:dispute:${facts.sessionId}`,
    );
  }
}

async function sessionOrderOf(deps: Deps, connection: ConnectionRow, session: StripeSession) {
  const orderId = orderIdOf(session);
  if (!orderId) {
    return null;
  }
  const [row] = await deps.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, connection.vendorId),
        eq(orders.mode, connection.mode),
        eq(orders.stripeConnectionId, connection.id),
        eq(orders.id, orderId),
      ),
    );
  return row ?? null;
}

function completion(
  deps: Deps,
  client: StripeClient,
  connection: ConnectionRow,
  session: StripeSession,
  found: OrderRow,
  facts: PaymentFacts,
): Apply {
  return async (tx) => {
    if (found.kind === "payment_link") {
      await lockLink(tx, found);
    }
    const order = await lockOrder(tx, connection, { id: found.id }, connection.id);
    if (order?.kind === "payment_link") {
      return completeLinkOrder(deps, client, tx, order, facts);
    }
    const isLate = order?.status === "expired" && order.stripeCheckoutSessionId === session.id;
    if (!order || (order.status !== "pending" && !isLate)) {
      return done("ignored");
    }
    if (isLate && (await isLicenseTaken(tx, order))) {
      return done((await markMismatch(tx, order, "late_payment", facts, deps.now())).result);
    }
    return done((await fulfillOrder(deps, tx, order, facts, { actor: SYSTEM, onIssueError: "mismatch" })).result);
  };
}

async function isLicenseTaken(tx: Tx, order: OrderRow): Promise<boolean> {
  if (order.licenseId === null) {
    return false;
  }
  const [other] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, order.vendorId),
        eq(orders.productId, order.productId),
        eq(orders.mode, order.mode),
        eq(orders.licenseId, order.licenseId),
        ne(orders.id, order.id),
        gt(orders.createdAt, order.createdAt),
        inArray(orders.status, ["pending", "paid", "refunded"]),
      ),
    )
    .limit(1);
  return other !== undefined;
}

function expiry(deps: Deps, connection: ConnectionRow, session: StripeSession): Apply {
  return async (tx) => {
    const orderId = orderIdOf(session);
    const order = orderId ? await lockOrder(tx, connection, { id: orderId }, connection.id) : null;
    if (order?.status !== "pending" || order.stripeCheckoutSessionId !== session.id) {
      return done("ignored");
    }
    const at = deps.now();
    await tx.update(orders).set({ status: "expired", updatedAt: at }).where(eq(orders.id, order.id));
    await recordEvent(tx, SYSTEM, {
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
    return done("applied");
  };
}

async function sessionApply(
  deps: Deps,
  client: StripeClient,
  connection: ConnectionRow,
  session: StripeSession,
): Promise<Apply | null> {
  if (session.status === "expired") {
    return expiry(deps, connection, session);
  }
  if (session.payment_status !== "paid") {
    return null;
  }
  const found = await sessionOrderOf(deps, connection, session);
  if (!found) {
    return null;
  }
  const facts = await readPaymentFacts(client, session);
  await cancelForDispute(client, facts);
  return completion(deps, client, connection, session, found, facts);
}

export async function settleSession(deps: Deps, connection: ConnectionRow, sessionId: string) {
  const client = await connectionClient(deps, connection);
  const apply = await sessionApply(deps, client, connection, await client.retrieveCheckoutSession(sessionId));
  const outcome = apply ? await deps.db.transaction(apply) : null;
  await outcome?.after?.();
  return outcome?.result ?? null;
}

async function recordInvoiceFailure(
  deps: Deps,
  tx: Tx,
  connection: ConnectionRow,
  stripeSubscriptionId: string,
  event: StripeEventPayload,
  message: string,
) {
  const failedAt = new Date(event.created * 1000);
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, connection.vendorId),
        eq(subscriptions.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
        eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId),
      ),
    )
    .for("update");
  if (!row) {
    return;
  }
  if (row.lastPaymentFailedAt === null || failedAt >= row.lastPaymentFailedAt) {
    await tx
      .update(subscriptions)
      .set({ lastPaymentError: message, lastPaymentFailedAt: failedAt, updatedAt: deps.now() })
      .where(eq(subscriptions.id, row.id));
  }
  await recordEvent(tx, SYSTEM, {
    action: "payment.failed",
    vendorId: row.vendorId,
    productId: row.productId,
    mode: row.mode,
    licenseId: row.licenseId,
    resellerId: sellerOf(row),
    at: deps.now(),
    data: { subscriptionId: row.id, stripeSubscriptionId, invoiceId: event.data.object.id ?? null, message },
  });
  const [license] = row.licenseId
    ? await tx
        .select({ customerId: licenses.customerId })
        .from(licenses)
        .where(and(eq(licenses.vendorId, row.vendorId), eq(licenses.id, row.licenseId)))
    : [];
  const name = license
    ? await customerName(tx, { vendorId: row.vendorId, mode: row.mode, customerId: license.customerId })
    : null;
  await emitNotice(tx, {
    type: "payment.failed",
    vendorId: row.vendorId,
    resellerId: sellerOf(row),
    mode: modeOf(row.mode),
    subject: { type: "subscription", ref: row.id, name: name ?? stripeSubscriptionId },
    data: { subscriptionId: row.id, stripeSubscriptionId, licenseId: row.licenseId, message },
    dedupeKey: `payment.failed:${event.id}`,
    at: deps.now(),
  });
}

async function invoiceEvent(
  deps: Deps,
  client: StripeClient,
  connection: ConnectionRow,
  event: StripeEventPayload,
): Promise<Apply | null> {
  const invoice = await client.retrieveInvoice(event.data.object.id ?? "");
  const stripeSubscriptionId = invoice.parent?.subscription_details?.subscription ?? null;
  const usagePeriodId = usagePeriodOf(invoice);
  if (usagePeriodId !== null) {
    return usageInvoiceEvent(deps, connection, event, { invoice, periodId: usagePeriodId });
  }
  if (stripeSubscriptionId === null) {
    return null;
  }
  const isFailure = event.type !== "invoice.paid" && invoice.status !== "paid";
  const message =
    event.type === "invoice.payment_action_required"
      ? "The payment needs to be confirmed by the card holder."
      : (invoice.last_finalization_error?.message ?? "The payment failed.");
  const orderId = isFailure
    ? ((await client.retrieveSubscription(stripeSubscriptionId)).metadata.orderId ?? null)
    : null;
  return async (tx) => {
    const order = isFailure && orderId ? await lockOrder(tx, connection, { id: orderId }, connection.id) : null;
    if (order?.status === "pending") {
      throw new OrderNotReady(order.id);
    }
    if (isFailure) {
      await recordInvoiceFailure(deps, tx, connection, stripeSubscriptionId, event, message);
    }
    const isKnown = await requestSync(tx, connection, stripeSubscriptionId, deps.now());
    return done(isKnown ? "applied" : "ignored");
  };
}

function usageInvoiceEvent(
  deps: Deps,
  connection: ConnectionRow,
  event: StripeEventPayload,
  input: { invoice: StripeInvoice; periodId: string },
): Apply | null {
  if (event.type === "invoice.paid" || input.invoice.status === "paid") {
    return null;
  }
  return async (tx) => {
    const isKnown = await recordUsageInvoiceProblem(tx, connection, {
      periodId: input.periodId,
      invoiceId: input.invoice.id,
      problem: "payment_failed",
      ref: event.id,
      now: deps.now(),
    });
    return done(isKnown ? "applied" : "ignored");
  };
}

async function localLicenseSubscription(tx: Tx, connection: ConnectionRow, stripeSubscriptionId: string) {
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, connection.vendorId),
        eq(subscriptions.mode, connection.mode),
        eq(subscriptions.stripeConnectionId, connection.id),
        eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId),
        eq(subscriptions.kind, "license"),
      ),
    )
    .for("no key update");
  return row?.licenseId ? { ...row, licenseId: row.licenseId } : null;
}

async function renewalInvoiceEvent(
  deps: Deps,
  client: StripeClient,
  connection: ConnectionRow,
  invoiceId: string,
): Promise<Apply | null> {
  const invoice = await client.retrieveInvoice(invoiceId);
  const stripeSubscriptionId = invoice.parent?.subscription_details?.subscription ?? null;
  if (stripeSubscriptionId === null || invoice.billing_reason !== RENEWAL_REASON || usagePeriodOf(invoice) !== null) {
    return null;
  }
  const facts = subscriptionFacts(await client.retrieveSubscription(stripeSubscriptionId));
  return async (tx) => {
    const row = await localLicenseSubscription(tx, connection, stripeSubscriptionId);
    if (!row) {
      return done("ignored");
    }
    const window = { startsAt: new Date(facts.periodStart), endsAt: new Date(facts.periodEnd) };
    if (LIVE_SUBSCRIPTION_STATUSES.includes(facts.status)) {
      await followSubscriptionPeriod(deps, tx, row, window);
    }
    const marked = await markRenewalInvoice(tx, row, window.startsAt, invoice.id);
    await requestSync(tx, connection, stripeSubscriptionId, deps.now());
    const after = marked.length === 0 ? null : () => closeRenewalPeriods(deps, row.vendorId, marked);
    return { result: "applied", after };
  };
}

function unbilledEndOf(subscription: StripeSubscription, suspensionReason: string | null): string | null {
  if (suspensionReason === "dispute" || subscription.cancellation_details?.reason === "payment_disputed") {
    return "dispute";
  }
  if (suspensionReason === "refund") {
    return "refund";
  }
  if (subscription.cancellation_details?.reason === "payment_failed") {
    return "payment_failed";
  }
  const endedAt = subscription.ended_at ?? null;
  return endedAt !== null && endedAt < licenseItemOf(subscription).current_period_end ? "canceled_immediately" : null;
}

async function deletionEvent(deps: Deps, connection: ConnectionRow, stripeSubscriptionId: string): Promise<Apply> {
  const client = await connectionClient(deps, connection);
  const subscription = await client.retrieveSubscription(stripeSubscriptionId);
  return async (tx) => {
    const isKnown = await requestSync(tx, connection, stripeSubscriptionId, deps.now());
    const row = await localLicenseSubscription(tx, connection, stripeSubscriptionId);
    const [license] = row
      ? await tx
          .select({ suspensionReason: licenses.suspensionReason })
          .from(licenses)
          .where(and(eq(licenses.vendorId, row.vendorId), eq(licenses.id, row.licenseId)))
      : [];
    const reason = row ? unbilledEndOf(subscription, license?.suspensionReason ?? null) : null;
    if (row && reason !== null) {
      const isCut = reason === "canceled_immediately" || reason === "refund";
      const endedAt = isCut && subscription.ended_at ? new Date(subscription.ended_at * 1000) : null;
      await skipSubscriptionPeriods(tx, row, { reason, endedAt, now: deps.now() });
    }
    return done(isKnown ? "applied" : "ignored");
  };
}

async function readEvent(deps: Deps, connection: ConnectionRow, event: StripeEventPayload): Promise<Apply | null> {
  if (event.type === DEAUTHORIZED) {
    return connection.kind === "connect"
      ? async (tx) => {
          await revokeStripeConnection({ db: tx, now: deps.now }, connection, "deauthorized");
          return done("applied");
        }
      : null;
  }
  const objectId = event.data.object.id ?? "";
  if (event.type === SUBSCRIPTION_DELETED) {
    return deletionEvent(deps, connection, objectId);
  }
  if (event.type === RENEWAL_INVOICE) {
    return renewalInvoiceEvent(deps, await connectionClient(deps, connection), connection, objectId);
  }
  if (SUBSCRIPTION_EVENTS.has(event.type)) {
    return async (tx) => done((await requestSync(tx, connection, objectId, deps.now())) ? "applied" : "ignored");
  }
  const isHandled =
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.expired" ||
    INVOICE_EVENTS.has(event.type) ||
    CHARGE_EVENTS.has(event.type);
  if (!isHandled) {
    return null;
  }
  const client = await connectionClient(deps, connection);
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.expired") {
    return sessionApply(deps, client, connection, await client.retrieveCheckoutSession(objectId));
  }
  if (INVOICE_EVENTS.has(event.type)) {
    return invoiceEvent(deps, client, connection, event);
  }
  const read = await readChargeEvent(client, event);
  const ending = read.stripeSubscriptionId;
  const isEnding =
    ending !== null && isSubscriptionEnding(read, await liveSubscriptionKind(deps.db, connection, ending));
  if (isEnding) {
    const reason =
      read.type === "charge.refunded" ? `refund:${read.charge.id}` : `dispute:${read.dispute?.id ?? read.charge.id}`;
    await client.updateSubscription(ending, { cancel_at_period_end: true }, `${ending}:${reason}`);
  }
  return async (tx) => {
    if (
      ending !== null &&
      !isEnding &&
      isSubscriptionEnding(read, await liveSubscriptionKind(tx, connection, ending))
    ) {
      throw new OrderNotReady(ending);
    }
    return done(await applyChargeEvent(deps, tx, connection, read));
  };
}

async function isSeen(deps: Deps, connection: ConnectionRow, eventId: string): Promise<boolean> {
  const [seen] = await deps.db
    .select({ id: stripeEvents.eventId })
    .from(stripeEvents)
    .where(and(eq(stripeEvents.stripeConnectionId, connection.id), eq(stripeEvents.eventId, eventId)));
  return seen !== undefined;
}

async function handleStripeEvent(base: Deps, connection: ConnectionRow, event: StripeEventPayload) {
  const deps = await withVendor(base, connection.vendorId);
  if (await isSeen(deps, connection, event.id)) {
    return;
  }
  const apply = await readEvent(deps, connection, event);
  const outcome = await deps.db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(stripeEvents)
      .values({
        vendorId: connection.vendorId,
        mode: connection.mode,
        stripeConnectionId: connection.id,
        eventId: event.id,
        type: event.type,
        receivedAt: deps.now(),
        result: "ignored",
      })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.eventId });
    if (!inserted || !apply) {
      return null;
    }
    const applied = await apply(tx);
    if (applied.result !== "ignored") {
      await tx
        .update(stripeEvents)
        .set({ result: applied.result })
        .where(and(eq(stripeEvents.stripeConnectionId, connection.id), eq(stripeEvents.eventId, event.id)));
    }
    return applied;
  });
  await outcome?.after?.();
}

export async function receiveConnectionEvent(
  deps: Deps,
  connectionId: string,
  payload: string,
  signature: string | undefined,
) {
  const [connection] = await deps.db
    .select()
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.id, connectionId),
        eq(stripeConnections.kind, "api_key"),
        ne(stripeConnections.status, "disconnected"),
      ),
    );
  if (!connection?.webhookSecretEnc) {
    throw invalidSignature();
  }
  const secret = await deps.secrets.open(
    deps.db,
    { vendorId: connection.vendorId },
    connection.webhookSecretEnc,
    connectionSecretAad(connection, "webhook"),
  );
  const event = verifyWebhookSignature(payload, signature, [secret], deps.now());
  if (event.livemode !== connection.livemode || event.account !== undefined) {
    return;
  }
  await handleStripeEvent(deps, connection, event);
}

export async function receiveConnectEvent(
  deps: Deps,
  mode: "test" | "live",
  payload: string,
  signature: string | undefined,
) {
  const platform = await connectPlatformOf(deps, deps.db, mode);
  if (!platform) {
    throw invalidSignature();
  }
  const event = verifyWebhookSignature(payload, signature, [platform.webhookSecret], deps.now());
  const isLive = mode === "live";
  if (event.livemode !== isLive || event.account === undefined) {
    return;
  }
  const connections = await deps.db
    .select()
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.kind, "connect"),
        eq(stripeConnections.accountId, event.account),
        eq(stripeConnections.livemode, isLive),
        ne(stripeConnections.status, "disconnected"),
      ),
    )
    .orderBy(stripeConnections.id);
  for (const connection of connections) {
    await handleStripeEvent(deps, connection, event);
  }
}
