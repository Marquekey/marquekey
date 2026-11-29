import { SUBSCRIPTION_STATUSES } from "@marquekey/db/subscriptions";
import { z } from "zod";
import {
  METER_PRODUCT_KIND,
  type StripeCharge,
  type StripeClient,
  type StripeInvoice,
  type StripeSession,
  type StripeSubscription,
  USAGE_PERIOD_METADATA,
  withAllLines,
} from "../infra/stripe.ts";

const SUPPORT_ITEM = "support";

const SubscriptionFacts = z.object({
  id: z.string(),
  status: z.enum(SUBSCRIPTION_STATUSES),
  customer: z.string(),
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  cancelAtPeriodEnd: z.boolean(),
  defaultPaymentMethod: z.string().nullable(),
});

export type SubscriptionFacts = z.infer<typeof SubscriptionFacts>;

const ChargeFacts = z.object({ refunded: z.boolean(), disputed: z.boolean() });

type ChargeFacts = z.infer<typeof ChargeFacts>;

export const PaymentFacts = z.object({
  sessionId: z.string(),
  mode: z.enum(["payment", "subscription", "setup"]),
  isPaid: z.boolean(),
  amount: z.number().int().nullable(),
  currency: z.string().nullable(),
  customer: z.string().nullable(),
  paymentIntentId: z.string().nullable(),
  paidThroughAt: z.iso.datetime().nullable(),
  subscription: SubscriptionFacts.nullable(),
  charge: ChargeFacts.nullable(),
});

export type PaymentFacts = z.infer<typeof PaymentFacts>;

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

type Item = StripeSubscription["items"]["data"][number];

const isMeter = (item: Item) => item.price.product.metadata.marquekey_kind === METER_PRODUCT_KIND;
const isSupport = (item: Item) => item.price.product.metadata.item === SUPPORT_ITEM;

export function itemsOf(subscription: StripeSubscription): {
  license: Item | null;
  support: Item | null;
  meters: Item[];
} {
  const items = subscription.items.data;
  return {
    license: items.find((item) => !isMeter(item) && !isSupport(item)) ?? null,
    support: items.find(isSupport) ?? null,
    meters: items.filter(isMeter),
  };
}

export function licenseItemOf(subscription: StripeSubscription): Item {
  return itemsOf(subscription).license ?? (subscription.items.data[0] as Item);
}

export function subscriptionFacts(subscription: StripeSubscription): SubscriptionFacts {
  const item = licenseItemOf(subscription);
  return {
    id: subscription.id,
    status: subscription.status,
    customer: subscription.customer,
    periodStart: iso(item.current_period_start),
    periodEnd: iso(item.current_period_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    defaultPaymentMethod: subscription.default_payment_method,
  };
}

export function usagePeriodOf(invoice: Pick<StripeInvoice, "metadata">): string | null {
  return invoice.metadata[USAGE_PERIOD_METADATA] ?? null;
}

function isUsageInvoice(invoice: Pick<StripeInvoice, "metadata">): boolean {
  return usagePeriodOf(invoice) !== null;
}

export function paidThroughOf(invoices: readonly StripeInvoice[]): Date | null {
  const ends = invoices
    .filter((invoice) => invoice.status === "paid" && !isUsageInvoice(invoice))
    .flatMap((invoice) => invoice.lines.data.map((line) => line.period.end));
  return ends.length === 0 ? null : new Date(Math.max(...ends) * 1000);
}

function chargeFacts(charge: StripeCharge | null): ChargeFacts | null {
  return charge ? { refunded: charge.refunded, disputed: charge.disputed } : null;
}

async function chargeOfIntent(client: StripeClient, paymentIntentId: string | null): Promise<StripeCharge | null> {
  if (paymentIntentId === null) {
    return null;
  }
  const intent = await client.retrievePaymentIntent(paymentIntentId);
  return intent.latest_charge === null ? null : client.retrieveCharge(intent.latest_charge);
}

export async function readPaymentFacts(client: StripeClient, session: StripeSession): Promise<PaymentFacts> {
  const subscription = session.subscription === null ? null : await client.retrieveSubscription(session.subscription);
  const invoice =
    session.invoice === null ? null : await withAllLines(client, await client.retrieveInvoice(session.invoice));
  const paymentIntentId =
    session.payment_intent ?? (invoice === null ? null : await client.paymentIntentOfInvoice(invoice.id));
  const charge = await chargeOfIntent(client, paymentIntentId);
  const firstPaid = invoice === null ? null : paidThroughOf([{ ...invoice, status: "paid" }]);
  return {
    sessionId: session.id,
    mode: session.mode,
    isPaid: session.payment_status === "paid",
    amount: session.amount_subtotal,
    currency: session.currency,
    customer: session.customer,
    paymentIntentId,
    paidThroughAt:
      (
        firstPaid ?? (subscription ? new Date(licenseItemOf(subscription).current_period_end * 1000) : null)
      )?.toISOString() ?? null,
    subscription: subscription === null ? null : subscriptionFacts(subscription),
    charge: chargeFacts(charge),
  };
}
