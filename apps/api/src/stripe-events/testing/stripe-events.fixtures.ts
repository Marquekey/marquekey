import { expect } from "bun:test";
import { orders } from "@marquekey/db/orders";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeCustomers } from "@marquekey/db/store-users";
import { stripeCustomers } from "@marquekey/db/stripe";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, type SeededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { type StripeInvoice, type StripeSubscription, signWebhookPayload } from "../../infra/stripe.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import type { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import type { Harness } from "../../infra/testing.ts";
import type { OrderTerms } from "../../orders/orders.checkout.ts";
import { storeProduct } from "../../prices/testing/store-pricing.fixtures.ts";
import { createStoreSession, storeHostOf } from "../../store-accounts/store-accounts.session.ts";

const DAY_SECONDS = 86_400;
let counter = 0;

export type Shop = Awaited<ReturnType<typeof openShop>>;

export interface ShopOptions {
  connect?: (owner: Awaited<ReturnType<typeof storeProduct>>["owner"]) => Promise<string>;
}

export async function openShop(harness: Harness, random: SeededRandom, options: ShopOptions = {}) {
  const vendorId = fixtureId(random, "ven_");
  const base = await storeProduct(harness, vendorId, {
    pricingModels: ["plans", "calculator"],
    intervals: [
      { interval: "P1M", discountPercent: 0, enabled: true },
      { interval: "P1Y", discountPercent: 20, enabled: true },
    ],
    storeEnabled: true,
    checkoutEnabled: true,
  });
  const { owner, productId, planId } = base;
  const post = async (path: string, body: unknown) => {
    const response = await harness.request(owner, "POST", path, body);
    expect(response.status).toBe(201);
    return (response.json as { id: string }).id;
  };
  await post("/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 4900, onceAmount: 99_000 });
  await post("/v1/prices", { productId, kind: "feature", featureKey: "reports", monthlyAmount: 3000 });
  await post("/v1/prices", { productId, kind: "feature", featureKey: "audit", monthlyAmount: 4000 });
  const preset = await post("/v1/store-plans", { productId, planId, nameLabels: { en: "Pro" }, isPublished: true });
  const connectionId =
    options.connect === undefined
      ? await (async () => {
          const connected = await harness.request(owner, "POST", "/v1/stripe/connections", {
            secretKey: `rk_test_Events${String(counter++).padStart(4, "0")}${random.bytes(12).toString("hex")}`,
          });
          expect(connected.status).toBe(201);
          return (connected.json as { connection: { id: string } }).connection.id;
        })()
      : await options.connect(owner);
  const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
  const host = `shop-${counter++}.events.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "phost_"),
    vendorId,
    productId,
    mode: "test",
    host,
    source: "txt",
    verificationToken: "token",
    verifiedAt: harness.clock.now(),
  });
  const ctx = fixtureContextOf(harness, "stripe-events", { vendorId, productId, mode: "test" });
  return { ...base, vendorId, ctx, preset, slug, host, connectionId };
}

export async function newBuyer(harness: Harness, s: Shop, random: SeededRandom) {
  const email = `buyer-${counter++}@example.test`;
  const [row] = await harness.db
    .insert(storeCustomers)
    .values({
      id: fixtureId(random, "scu_"),
      vendorId: s.vendorId,
      mode: "test",
      email,
      emailVerifiedAt: harness.clock.now(),
      name: "Ada",
      locale: "en",
      createdAt: harness.clock.now(),
    })
    .returning();
  if (!row) {
    throw new Error("no store customer");
  }
  const customer = await makeCustomer(s.ctx, { name: `Company ${counter++}` });
  await makeContact(s.ctx, { customer, email, portalRole: "manager" });
  const host = await storeHostOf(harness.deps, s.host);
  const session = await harness.db.transaction((tx) =>
    createStoreSession(harness.deps, tx, host, row.id, { ip: "203.0.113.9", userAgent: null }),
  );
  return { id: row.id, email, customerId: customer.id, cookie: `mk_store_test=${session.cookie}` };
}

export type Buyer = Awaited<ReturnType<typeof newBuyer>>;

export async function placeOrder(harness: Harness, s: Shop, who: Buyer, body: Record<string, unknown>) {
  const response = await harness.request(null, "POST", `http://${s.host}/v1/store/${s.slug}/checkout`, body, {
    headers: { origin: `http://${s.host}`, cookie: who.cookie },
  });
  expect(response.status).toBe(200);
  return orderRow(harness, (response.json as { orderId: string }).orderId);
}

export async function orderRow(harness: Harness, id: string) {
  const [row] = await harness.db.select().from(orders).where(eq(orders.id, id));
  if (!row) {
    throw new Error(`no order ${id}`);
  }
  return row;
}

type OrderRow = Awaited<ReturnType<typeof orderRow>>;

export interface StripeEventInput {
  id: string;
  type: string;
  object: string;
  created?: number;
  livemode?: boolean;
  account?: string;
}

export function eventBody(input: StripeEventInput, at: Date) {
  return {
    id: input.id,
    object: "event",
    type: input.type,
    created: input.created ?? Math.floor(at.getTime() / 1000),
    livemode: input.livemode ?? false,
    ...(input.account ? { account: input.account } : {}),
    data: { object: { id: input.object } },
  };
}

export function secretOf(stripe: FakeStripe, connectionId: string): string {
  const endpoint = [...stripe.endpoints.values()].find((item) =>
    item.url.endsWith(`/v1/stripe/webhook/${connectionId}`),
  );
  if (!endpoint) {
    throw new Error(`no endpoint for ${connectionId}`);
  }
  return endpoint.secret;
}

export async function deliver(harness: Harness, stripe: FakeStripe, connectionId: string, input: StripeEventInput) {
  const body = eventBody(input, harness.clock.now());
  const signature = signWebhookPayload(secretOf(stripe, connectionId), JSON.stringify(body), harness.clock.now());
  return harness.request(null, "POST", `/v1/stripe/webhook/${connectionId}`, body, {
    headers: { "stripe-signature": signature },
  });
}

export interface PaidOrder {
  order: OrderRow;
  sessionId: string;
  subscriptionId: string | null;
  invoices: string[];
  charges: string[];
  paymentIntents: string[];
}

function seconds(at: Date) {
  return Math.floor(at.getTime() / 1000);
}

export class StripeWorld {
  private sequence = 0;
  private readonly stripe: FakeStripe;
  private readonly prefix: string;

  constructor(stripe: FakeStripe, prefix: string) {
    this.stripe = stripe;
    this.prefix = prefix;
  }

  id(kind: string): string {
    this.sequence += 1;
    return `${kind}_${this.prefix}${String(this.sequence).padStart(5, "0")}`;
  }

  private charge(amount: number) {
    const chargeId = this.id("ch");
    const intentId = this.id("pi");
    this.stripe.charges.set(chargeId, {
      id: chargeId,
      amount,
      amount_refunded: 0,
      refunded: false,
      disputed: false,
      payment_intent: intentId,
    });
    return { chargeId, intentId };
  }

  invoice(
    subscriptionId: string,
    period: { start: number; end: number },
    amount: number,
    status: StripeInvoice["status"],
  ) {
    const invoiceId = this.id("in");
    const { chargeId, intentId } = this.charge(amount);
    this.stripe.invoices.set(invoiceId, {
      id: invoiceId,
      status,
      metadata: {},
      amount_due: amount,
      last_finalization_error: null,
      parent: { subscription_details: { subscription: subscriptionId } },
      lines: { data: [{ period }] },
    });
    this.stripe.invoicePayments.push({ invoice: invoiceId, paymentIntent: intentId });
    this.stripe.paymentIntents.set(intentId, { id: intentId, metadata: {}, latest_charge: chargeId });
    return { invoiceId, chargeId, intentId };
  }

  async stripeCustomerOf(harness: Harness, order: OrderRow) {
    const [row] = await harness.db
      .select()
      .from(stripeCustomers)
      .where(eq(stripeCustomers.customerId, order.customerId));
    return row?.stripeCustomerId ?? null;
  }

  async paySubscription(harness: Harness, order: OrderRow, start: Date, options: { amount?: number } = {}) {
    const terms = order.terms as unknown as OrderTerms;
    const quote = terms.quote as { kind: "subscription"; unitAmount: number; supportAmount: number; months: number };
    const sessionId = order.stripeCheckoutSessionId as string;
    const subscriptionId = this.id("sub");
    const end = seconds(start) + quote.months * 30 * DAY_SECONDS;
    const first = this.invoice(subscriptionId, { start: seconds(start), end }, order.amount, "paid");
    const items: StripeSubscription["items"]["data"] =
      order.kind === "support"
        ? []
        : [
            {
              id: this.id("si"),
              quantity: Number(terms.request.instances),
              current_period_start: seconds(start),
              current_period_end: end,
              metadata: {},
              price: { unit_amount: quote.unitAmount, product: { id: this.id("prod"), metadata: { item: "license" } } },
            },
          ];
    if (quote.supportAmount > 0) {
      items.push({
        id: this.id("si"),
        quantity: 1,
        current_period_start: seconds(start),
        current_period_end: end,
        metadata: {},
        price: { unit_amount: quote.supportAmount, product: { id: this.id("prod"), metadata: { item: "support" } } },
      });
    }
    const customer = await this.stripeCustomerOf(harness, order);
    this.stripe.subscriptions.set(subscriptionId, {
      id: subscriptionId,
      status: "active",
      customer: customer ?? "",
      cancel_at_period_end: false,
      metadata: { orderId: order.id },
      default_payment_method: null,
      items: { data: items },
    });
    this.stripe.sessions.set(sessionId, {
      id: sessionId,
      mode: "subscription",
      status: "complete",
      payment_status: "paid",
      amount_subtotal: options.amount ?? order.amount,
      currency: order.currency,
      customer,
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      subscription: subscriptionId,
      payment_intent: null,
      invoice: first.invoiceId,
    });
    return { sessionId, subscriptionId, first, periodSeconds: end - seconds(start) };
  }

  renew(subscriptionId: string, amount: number, status: StripeInvoice["status"]) {
    const subscription = this.stripe.subscriptions.get(subscriptionId);
    if (!subscription) {
      throw new Error(`no subscription ${subscriptionId}`);
    }
    const [item] = subscription.items.data;
    const length = (item?.current_period_end ?? 0) - (item?.current_period_start ?? 0);
    const start = item?.current_period_end ?? 0;
    for (const entry of subscription.items.data) {
      entry.current_period_start = start;
      entry.current_period_end = start + length;
    }
    subscription.status = status === "paid" ? "active" : "past_due";
    return this.invoice(subscriptionId, { start, end: start + length }, amount, status);
  }

  async payOnce(harness: Harness, order: OrderRow, options: { amount?: number } = {}) {
    const sessionId = order.stripeCheckoutSessionId as string;
    const { chargeId, intentId } = this.charge(order.amount);
    this.stripe.paymentIntents.set(intentId, {
      id: intentId,
      metadata: { orderId: order.id },
      latest_charge: chargeId,
    });
    this.stripe.sessions.set(sessionId, {
      id: sessionId,
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      amount_subtotal: options.amount ?? order.amount,
      currency: order.currency,
      customer: await this.stripeCustomerOf(harness, order),
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      subscription: null,
      payment_intent: intentId,
      invoice: null,
    });
    return { sessionId, chargeId, intentId };
  }

  refund(chargeId: string, amount?: number) {
    const charge = this.stripe.charges.get(chargeId);
    if (!charge) {
      throw new Error(`no charge ${chargeId}`);
    }
    charge.amount_refunded = amount ?? charge.amount;
    charge.refunded = charge.amount_refunded >= charge.amount;
  }

  dispute(chargeId: string, status = "needs_response") {
    const charge = this.stripe.charges.get(chargeId);
    if (!charge) {
      throw new Error(`no charge ${chargeId}`);
    }
    charge.disputed = true;
    const disputeId = this.id("dp");
    this.stripe.disputes.set(disputeId, { id: disputeId, charge: chargeId, status, reason: "fraudulent" });
    return disputeId;
  }
}
