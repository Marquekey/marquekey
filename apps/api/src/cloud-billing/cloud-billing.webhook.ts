import { platformStripeEvents, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import { refreshActiveLicenses } from "../cloud-plans/cloud-plans.snapshot.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import {
  type Applied,
  applySubscription,
  assertCloud,
  readBillingSettings,
  recordWebhookError,
  stripeClientOf,
  webhookSecretsOf,
} from "./cloud-billing.service.ts";
import {
  expandable,
  type StripeClient,
  StripeSignatureError,
  type StripeSubscriptionObject,
  verifyWebhookSignature,
} from "./cloud-billing.stripe.ts";

const text = z.string().nullish();
const metadata = z.record(z.string(), z.string()).nullish();
const paymentError = z.object({ message: z.string().optional() }).nullish();

const EventObjectSchema = z.object({
  id: z.string(),
  customer: expandable.nullish(),
  subscription: expandable.nullish(),
  charge: expandable.nullish(),
  client_reference_id: text,
  metadata,
  last_finalization_error: paymentError,
  parent: z
    .object({ subscription_details: z.object({ subscription: expandable.nullish(), metadata }).nullish() })
    .nullish(),
});

type EventObject = z.infer<typeof EventObjectSchema>;

const SUBSCRIPTION_EVENTS = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
]);
const CHARGE_EVENTS = new Set(["charge.refunded", "charge.dispute.created"]);
const PAYMENT_FAILURE_EVENTS = new Set(["invoice.payment_failed", "invoice.payment_action_required"]);
const SYSTEM = { type: "system" } as const;

const RECEIVED = { received: true as const };

function invalidSignature() {
  return new AppError("invalid_webhook_signature", defineMessage("the Stripe signature does not match"));
}

async function liveVendorOf(deps: Deps, vendorId: string | null | undefined, customerId: string) {
  if (!vendorId) {
    return null;
  }
  const scoped = await withVendor(deps, vendorId);
  const [row] = await scoped.db
    .select({ vendorId: vendorSubscriptions.vendorId })
    .from(vendorSubscriptions)
    .innerJoin(vendors, eq(vendors.id, vendorSubscriptions.vendorId))
    .where(
      and(
        eq(vendorSubscriptions.vendorId, vendorId),
        eq(vendorSubscriptions.stripeCustomerId, customerId),
        ne(vendors.status, "deleted"),
      ),
    );
  return row ? scoped : null;
}

function receiptOf(deps: Deps, event: { id: string; type: string }) {
  return (tx: Pick<Tx, "insert">) =>
    tx
      .insert(platformStripeEvents)
      .values({ id: event.id, type: event.type, receivedAt: deps.now() })
      .onConflictDoNothing()
      .returning({ id: platformStripeEvents.id });
}

async function receiveCharge(
  deps: Deps,
  stripe: StripeClient,
  event: { id: string; type: string },
  object: EventObject,
) {
  const recordReceipt = receiptOf(deps, event);
  const isRefund = event.type === "charge.refunded";
  const chargeId = isRefund ? object.id : object.charge;
  if (!chargeId) {
    await recordReceipt(deps.db);
    return;
  }
  const customerId = object.customer ?? (await stripe.getCharge(chargeId)).customer;
  const customer = customerId ? await stripe.getCustomer(customerId) : null;
  const scoped = customer ? await liveVendorOf(deps, customer.metadata.vendorId, customer.id) : null;
  const vendorId = customer?.metadata.vendorId;
  if (!scoped || !customerId || !vendorId) {
    await recordReceipt(deps.db);
    return;
  }
  await scoped.db.transaction(async (tx) => {
    const [inserted] = await recordReceipt(tx);
    if (!inserted) {
      return;
    }
    const at = deps.now();
    if (isRefund) {
      await recordEvent(tx, SYSTEM, {
        action: "billing.charge_refunded",
        vendorId,
        at,
        data: { chargeId, customerId },
      });
      return;
    }
    await recordEvent(tx, SYSTEM, {
      action: "billing.charge_disputed",
      vendorId,
      at,
      data: { chargeId, disputeId: object.id, customerId },
    });
  });
}

async function paymentErrorOf(stripe: StripeClient, type: string, object: EventObject) {
  if (type === "invoice.paid") {
    return null;
  }
  if (!PAYMENT_FAILURE_EVENTS.has(type)) {
    return undefined;
  }
  const finalization = object.last_finalization_error?.message;
  if (finalization) {
    return finalization;
  }
  const paymentIntentId = await stripe.findInvoicePaymentIntent(object.id);
  if (!paymentIntentId) {
    return null;
  }
  return (await stripe.getPaymentIntent(paymentIntentId)).last_payment_error?.message ?? null;
}

function subscriptionIdOf(type: string, object: EventObject) {
  if (type === "checkout.session.completed") {
    return object.subscription;
  }
  if (type.startsWith("customer.subscription.")) {
    return object.id;
  }
  return object.parent?.subscription_details?.subscription;
}

async function cancelDoubleCheckout(deps: Deps, stripe: StripeClient, subscription: StripeSubscriptionObject) {
  try {
    if (subscription.status !== "canceled") {
      await stripe.cancelSubscription(
        subscription.id,
        { prorate: false, invoice_now: false },
        `cancel-double-${subscription.id}`,
      );
    }
    const paymentIntent = subscription.latest_invoice
      ? await stripe.findInvoicePaymentIntent(subscription.latest_invoice)
      : null;
    if (paymentIntent) {
      await stripe.createRefund({ payment_intent: paymentIntent }, `refund-double-${subscription.id}`);
    }
  } catch (error) {
    deps.log("cloud.billing.double_checkout_cancel_failed", { subscriptionId: subscription.id, error: String(error) });
  }
}

export async function receiveStripeWebhook(deps: Deps, input: { payload: string; signature: string | undefined }) {
  await assertCloud(deps);
  const settings = await readBillingSettings(deps.db);
  const secrets = settings ? await webhookSecretsOf(deps, settings) : [];
  if (!settings?.stripeSecretKeyEnc || secrets.length === 0) {
    throw invalidSignature();
  }
  let event: ReturnType<typeof verifyWebhookSignature>;
  try {
    event = verifyWebhookSignature(input.payload, input.signature, secrets, deps.now());
  } catch (error) {
    if (error instanceof StripeSignatureError) {
      await recordWebhookError(deps, error.message);
      throw invalidSignature();
    }
    throw error;
  }
  if (event.account !== undefined) {
    return RECEIVED;
  }
  const [seen] = await deps.db
    .select({ id: platformStripeEvents.id })
    .from(platformStripeEvents)
    .where(eq(platformStripeEvents.id, event.id));
  if (seen) {
    return RECEIVED;
  }
  const recordReceipt = receiptOf(deps, event);
  const parsed = EventObjectSchema.safeParse(event.data.object);
  const isCharge = CHARGE_EVENTS.has(event.type);
  if (!parsed.success || !(isCharge || SUBSCRIPTION_EVENTS.has(event.type))) {
    await recordReceipt(deps.db);
    return RECEIVED;
  }
  const object = parsed.data;
  const stripe = await stripeClientOf(deps, settings.stripeSecretKeyEnc);
  try {
    if (isCharge) {
      await receiveCharge(deps, stripe, event, object);
      return RECEIVED;
    }
    const subscriptionId = subscriptionIdOf(event.type, object);
    if (!subscriptionId) {
      await recordReceipt(deps.db);
      return RECEIVED;
    }
    const lastPaymentError = await paymentErrorOf(stripe, event.type, object);
    const readAt = deps.now();
    const subscription = await stripe.getSubscription(subscriptionId);
    const scoped = await liveVendorOf(deps, subscription.metadata.vendorId, subscription.customer);
    const vendorId = subscription.metadata.vendorId;
    if (!scoped || !vendorId) {
      await recordReceipt(deps.db);
      return RECEIVED;
    }
    const applied: Applied | null = await scoped.db.transaction(async (tx) => {
      const [inserted] = await recordReceipt(tx);
      if (!inserted) {
        return null;
      }
      return applySubscription(tx, vendorId, subscription, readAt, lastPaymentError);
    });
    if (applied?.outcome === "double_checkout") {
      await cancelDoubleCheckout(deps, stripe, subscription);
    }
    if (applied?.isPlanChanged) {
      await refreshActiveLicenses(deps, vendorId);
    }
    return RECEIVED;
  } catch (error) {
    await recordWebhookError(deps, `${event.type}: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}
