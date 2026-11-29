import { afterEach, beforeEach, expect, test } from "bun:test";
import { licenseOverrides } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { usagePeriods } from "@marquekey/db/usage";
import { asc, eq } from "drizzle-orm";
import { itemLineQuantity, type StripeSubscription } from "../../infra/stripe.ts";
import { eventsOf } from "../../infra/testing/fixtures.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { runConcurrently, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { outboxOf } from "../../notifications/test/notifications.lab.ts";
import { connectionClient } from "../../stripe-connections/stripe-connections.service.ts";
import { itemsOf } from "../../stripe-events/stripe-events.facts.ts";
import { runDueSyncs } from "../../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "../../stripe-events/testing/stripe-events.fixtures.ts";
import { openDuePeriods } from "../../usage/usage.jobs.ts";
import { raisePrepaidQuantity } from "../../usage/usage.periods.ts";
import { projectedOverage } from "../../usage/usage.view.ts";
import { meterProductOf, renewMeterItem } from "./metering.subscription.ts";

const harness = useHarness("metering_subscription");

afterEach(() => {
  harness.deps.marquekeyPublicKeys = undefined;
});
const random = seededRandom("metering-subscription");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const at = (month: number, day: number, hour = 12) => new Date(Date.UTC(2026, month - 1, day, hour));

type Item = StripeSubscription["items"]["data"][number];

async function meterRow(id: string) {
  const [row] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, id));
  if (!row) {
    throw new Error(`no meter ${id}`);
  }
  return row;
}

async function periodsOf(licenseId: string) {
  return harness.db
    .select()
    .from(usagePeriods)
    .where(eq(usagePeriods.licenseId, licenseId))
    .orderBy(asc(usagePeriods.startsAt));
}

async function localSubscription(stripeSubscriptionId: string) {
  const [row] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
  if (!row) {
    throw new Error(`no subscription ${stripeSubscriptionId}`);
  }
  return row;
}

async function syncNow(stripeSubscriptionId: string) {
  await harness.db
    .update(subscriptions)
    .set({ syncRequestedAt: harness.clock.now() })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
  await runDueSyncs(harness.deps);
}

async function clientOf(s: Shop) {
  const [connection] = await harness.db
    .select()
    .from(stripeConnections)
    .where(eq(stripeConnections.id, s.connectionId));
  if (!connection) {
    throw new Error("no connection");
  }
  return connectionClient(harness.deps, connection);
}

type CheckoutLine = Record<string, unknown> & {
  quantity: number;
  price_data: Record<string, unknown> & { unit_amount: number; product?: string };
};

const subtotalOf = (lines: readonly CheckoutLine[]) =>
  lines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);

async function subscribedWithMeter(
  meter: { minQuantity?: number; unitAmount?: number } = {},
  charged: (subtotal: number) => number = (subtotal) => subtotal,
) {
  harness.clock.set(at(1, 1, 0));
  const s = await openShop(harness, random);
  const created = await makeUsageMeter(s.ctx, {
    key: "seats",
    unitAmount: 200,
    includedDefault: 10,
    createdAt: new Date("2025-12-01T00:00:00Z"),
    ...meter,
  });
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 2 });
  const lines = stripe.checkoutSessions.at(-1)?.params.line_items as unknown as CheckoutLine[];
  const w = new StripeWorld(stripe, `ms${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now(), { amount: charged(subtotalOf(lines)) });
  const subscription = stripe.subscriptions.get(paid.subscriptionId) as StripeSubscription;
  const meterLine = lines.find((line) => line.price_data.product !== undefined);
  if (meterLine) {
    const product = String(meterLine.price_data.product);
    const [license] = subscription.items.data as [Item];
    const item: Item = {
      id: w.id("si"),
      quantity: Number(meterLine.quantity),
      current_period_start: license.current_period_start,
      current_period_end: license.current_period_end,
      metadata: {},
      price: {
        unit_amount: meterLine.price_data.unit_amount,
        recurring: { interval: "month", interval_count: 1 },
        product: {
          id: product,
          metadata: stripe.products.find((entry) => entry.id === product)?.params.metadata as Record<string, string>,
        },
      },
    };
    subscription.items.data.push(item);
    stripe.invoices.get(paid.first.invoiceId)?.lines.data.push({
      quantity: item.quantity,
      period: { start: license.current_period_start, end: license.current_period_end },
      parent: { subscription_item_details: { subscription_item: item.id } },
    });
  }
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(delivered.status).toBe(200);
  await runDueSyncs(harness.deps);
  await openDuePeriods(harness.deps);
  await syncNow(paid.subscriptionId);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  return { s, w, who, order, paid, lines, licenseId, meter: created };
}

async function renewal(subscriptionId: string) {
  const subscription = stripe.subscriptions.get(subscriptionId) as StripeSubscription;
  const [first] = subscription.items.data as [Item];
  const length = first.current_period_end - first.current_period_start;
  const start = first.current_period_end;
  for (const item of subscription.items.data) {
    item.current_period_start = start;
    item.current_period_end = start + length;
  }
  const invoiceId = stripe.draftRenewal(subscriptionId);
  harness.clock.set(new Date((start + 60) * 1000));
  await syncNow(subscriptionId);
  return invoiceId;
}

test("the checkout adds the meter item only with min_quantity above 0, on a Product made once per connection", async () => {
  const plain = await subscribedWithMeter();
  expect(plain.lines).toHaveLength(1);
  expect(stripe.products).toHaveLength(0);
  expect((await localSubscription(plain.paid.subscriptionId)).meterItems).toEqual({});

  const metered = await subscribedWithMeter({ minQuantity: 1 });
  expect(metered.lines).toHaveLength(2);
  const [product] = stripe.products;
  expect(product?.params).toEqual({
    name: "Seats",
    metadata: { marquekey_kind: "meter", meterId: metered.meter.id },
  });
  expect(product?.idempotencyKey).toBe(`${metered.meter.id}:${metered.s.connectionId}:product`);
  expect(metered.lines[1]).toEqual({
    quantity: 1,
    price_data: {
      currency: metered.order.currency,
      unit_amount: 200,
      recurring: { interval: "month", interval_count: 1 },
      product: product?.id,
    },
  });
  expect((await meterRow(metered.meter.id)).stripeProductIds).toEqual({
    [metered.s.connectionId]: String(product?.id),
  });
  expect(metered.order.amount).toBe(9800);
  expect(await orderRow(harness, metered.order.id)).toMatchObject({ status: "paid", amount: 9800 });
  const paidMails = await outboxOf(harness, metered.s.vendorId);
  expect(paidMails.some(({ mail }) => mail.text.includes("$100.00"))).toBe(true);
  expect(paidMails.some(({ mail }) => mail.text.includes("$98.00"))).toBe(false);

  const subscription = await (await clientOf(metered.s)).retrieveSubscription(metered.paid.subscriptionId);
  const items = itemsOf(subscription);
  expect(items.license?.price.unit_amount).toBe(4900);
  expect(items.meters.map((item) => item.price.product.id)).toEqual([String(product?.id)]);
  const local = await localSubscription(metered.paid.subscriptionId);
  expect(local.meterItems).toEqual({ [metered.meter.id]: String(items.meters[0]?.id) });
  const [overrides] = await harness.db
    .select()
    .from(licenseOverrides)
    .where(eq(licenseOverrides.licenseId, metered.licenseId));
  expect(overrides?.maxActivations).toBe(2);
  const [first] = await periodsOf(metered.licenseId);
  expect(first).toMatchObject({ status: "open", prepaidQuantity: 1, included: 10 });
});

test("a session that does not charge exactly the plan and the meter line ends as a mismatch", async () => {
  const short = await subscribedWithMeter({ minQuantity: 1 }, (subtotal) => subtotal - 200);
  expect(await orderRow(harness, short.order.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "charge_mismatch",
  });
  const long = await subscribedWithMeter({ minQuantity: 1 }, (subtotal) => subtotal + 200);
  expect(await orderRow(harness, long.order.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "charge_mismatch",
  });
  const plain = await subscribedWithMeter({}, (subtotal) => subtotal + 200);
  expect(await orderRow(harness, plain.order.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "charge_mismatch",
  });
});

test("the Product of a meter is created once per connection, also under concurrency", async () => {
  const { s, meter } = await subscribedWithMeter();
  const client = await clientOf(s);
  const row = await meterRow(meter.id);
  const settled = await runConcurrently(4, async () => meterProductOf(harness.deps, client, s.connectionId, row));
  const ids = settled.map((result) => (result.status === "fulfilled" ? result.value : null));
  expect(settled.every((result) => result.status === "fulfilled")).toBe(true);
  expect(new Set(ids).size).toBe(1);
  expect(stripe.products).toHaveLength(1);
  const other = await meterProductOf(harness.deps, client, "stc_other", await meterRow(meter.id));
  expect(other).not.toBe(ids[0]);
  expect(await meterProductOf(harness.deps, client, s.connectionId, await meterRow(meter.id))).toBe(ids[0] as string);
  expect(stripe.products).toHaveLength(2);
  expect((await meterRow(meter.id)).stripeProductIds).toEqual({ [s.connectionId]: String(ids[0]), stc_other: other });
});

test("raising and lowering the quantity charge exactly max(value, included + paid) minus included per period", async () => {
  const { s, paid, licenseId, meter, order } = await subscribedWithMeter();
  const client = await clientOf(s);
  const subscriptionId = paid.subscriptionId;
  const cycles = [
    { value: 17, unitAmount: 200, renewalLine: 0, quantity: 7, adjustment: { units: 7, amount: 1400 } },
    { value: 12, unitAmount: 250, renewalLine: 7, quantity: 2, adjustment: null },
    { value: 20, unitAmount: 250, renewalLine: 2, quantity: 10, adjustment: { units: 8, amount: 2000 } },
  ];
  const expected = [
    { prepaid: 0, overage: 7, paidUnits: 7 },
    { prepaid: 7, overage: 0, paidUnits: 7 },
    { prepaid: 7, overage: 3, paidUnits: 10 },
    { prepaid: 10 },
  ];
  for (const [index, cycle] of cycles.entries()) {
    await harness.db.update(usageMeters).set({ unitAmount: cycle.unitAmount }).where(eq(usageMeters.id, meter.id));
    const [open] = (await periodsOf(licenseId)).slice(-1);
    await harness.db
      .update(usagePeriods)
      .set({ observedMax: cycle.value })
      .where(eq(usagePeriods.id, open?.id ?? ""));
    const invoiceId = await renewal(subscriptionId);
    const all = await periodsOf(licenseId);
    const [closing, next] = all.slice(-2);
    if (!closing || !next) {
      throw new Error("no periods");
    }
    expect(closing).toMatchObject({ status: "closing", prepaidQuantity: expected[index]?.prepaid });
    expect(projectedOverage(closing)).toBe(expected[index]?.overage as number);
    const charged = closing.prepaidQuantity + projectedOverage(closing);
    expect(charged).toBe(Math.max(cycle.value, closing.included + closing.prepaidQuantity) - closing.included);
    expect(charged).toBe(expected[index]?.paidUnits as number);
    const local = await localSubscription(subscriptionId);
    const itemId = local.meterItems[meter.id];
    const billed = itemId === undefined ? 0 : itemLineQuantity([stripe.invoices.get(invoiceId) as never], itemId);
    expect(billed).toBe(cycle.renewalLine);
    const result = await renewMeterItem(harness.deps, {
      client,
      connectionId: s.connectionId,
      currency: order.currency,
      subscription: await client.retrieveSubscription(subscriptionId),
      meter: await meterRow(meter.id),
      closing,
      next,
      billedQuantity: billed,
    });
    expect(result).toMatchObject({ quantity: cycle.quantity, billedQuantity: billed, adjustment: cycle.adjustment });
    await harness.db.transaction((tx) => raisePrepaidQuantity(tx, next, result.nextPrepaid));
    await syncNow(subscriptionId);
    const item = itemsOf(await client.retrieveSubscription(subscriptionId)).meters[0];
    expect(item).toMatchObject({
      quantity: cycle.quantity,
      price: { unit_amount: cycle.unitAmount, recurring: { interval: "month", interval_count: 1 } },
    });
    expect(stripe.subscriptionItemCalls.at(-1)?.params).toMatchObject({ proration_behavior: "none" });
    expect(stripe.subscriptionItemCalls.at(-1)?.idempotencyKey).toBe(`${closing.id}:meter_item`);
  }
  const [last] = (await periodsOf(licenseId)).slice(-1);
  expect(last?.prepaidQuantity).toBe(expected[3]?.prepaid as number);
  expect(stripe.subscriptionItemCalls.map((call) => call.operation)).toEqual(["create", "update", "update"]);
  expect(stripe.subscriptionItemCalls[0]?.params).toMatchObject({
    subscription: subscriptionId,
    quantity: 7,
    price_data: { unit_amount: 200, product: (await meterRow(meter.id)).stripeProductIds[s.connectionId] },
  });
  expect(stripe.subscriptionItemCalls[1]?.params).toMatchObject({ quantity: 2, price_data: { unit_amount: 250 } });
  expect(stripe.subscriptionItemCalls[2]?.params).toEqual({ quantity: 10, proration_behavior: "none" });
});

test("a meter item deleted in Stripe is noted as an anomaly and the next close creates it again", async () => {
  const { s, paid, licenseId, meter, order } = await subscribedWithMeter({ minQuantity: 2 });
  const fake = stripe.subscriptions.get(paid.subscriptionId) as StripeSubscription;
  const lost = itemsOf(fake).meters[0] as Item;
  fake.items.data = fake.items.data.filter((item) => item.id !== lost.id);
  await syncNow(paid.subscriptionId);
  expect((await localSubscription(paid.subscriptionId)).meterItems).toEqual({});
  const [open] = await periodsOf(licenseId);
  expect(open?.anomalies).toEqual([
    { kind: "meter_item_missing", at: harness.clock.now().toISOString(), detail: { ref: lost.id, itemId: lost.id } },
  ]);
  const anomalies = await eventsOf(harness, s.vendorId, "usage.anomaly");
  expect(anomalies.map((event) => event.data)).toEqual([
    { periodId: open?.id, meterId: meter.id, kind: "meter_item_missing", ref: lost.id, itemId: lost.id },
  ]);
  await syncNow(paid.subscriptionId);
  expect((await periodsOf(licenseId))[0]?.anomalies).toHaveLength(1);
  await harness.db
    .update(usagePeriods)
    .set({ observedMax: 13 })
    .where(eq(usagePeriods.id, open?.id ?? ""));
  await renewal(paid.subscriptionId);
  const [closing, next] = await periodsOf(licenseId);
  const client = await clientOf(s);
  const result = await renewMeterItem(harness.deps, {
    client,
    connectionId: s.connectionId,
    currency: order.currency,
    subscription: await client.retrieveSubscription(paid.subscriptionId),
    meter: await meterRow(meter.id),
    closing: closing as never,
    next: next as never,
    billedQuantity: 0,
  });
  expect(result).toMatchObject({ quantity: 3, adjustment: { units: 3, amount: 600 } });
  expect(stripe.subscriptionItemCalls.map((call) => call.operation)).toEqual(["create"]);
  await syncNow(paid.subscriptionId);
  expect((await localSubscription(paid.subscriptionId)).meterItems).toEqual({ [meter.id]: String(result.itemId) });
});

test("archiving a meter removes its item from the subscription at once without proration", async () => {
  const { s, paid, licenseId, meter } = await subscribedWithMeter({ minQuantity: 1 });
  const itemId = (await localSubscription(paid.subscriptionId)).meterItems[meter.id];
  const archived = await harness.request(s.owner, "POST", `/v1/meters/${meter.id}/archive`);
  expect(archived.status).toBe(200);
  expect(archived.json).toMatchObject({ status: "archiving" });
  expect(stripe.subscriptionItemCalls).toEqual([
    {
      account: expect.any(String),
      operation: "delete",
      id: itemId as string,
      params: { proration_behavior: "none" },
      idempotencyKey: `${meter.id}:${itemId}:remove:${harness.clock.now().getTime()}`,
    },
  ]);
  expect(itemsOf(stripe.subscriptions.get(paid.subscriptionId) as StripeSubscription).meters).toEqual([]);
  expect((await localSubscription(paid.subscriptionId)).syncRequestedAt).not.toBeNull();
  await runDueSyncs(harness.deps);
  expect((await localSubscription(paid.subscriptionId)).meterItems).toEqual({});
  const [open] = await periodsOf(licenseId);
  expect(open?.anomalies).toEqual([]);
});

test("without usage.metering archiving still removes the item from the subscription at once", async () => {
  const { s, paid, meter } = await subscribedWithMeter({ minQuantity: 1 });
  const itemId = (await localSubscription(paid.subscriptionId)).meterItems[meter.id];
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    harness.deps.marquekeyPublicKeys = [issuer.publicKey];
    const archived = await harness.request(s.owner, "POST", `/v1/meters/${meter.id}/archive`);
    expect(archived.status).toBe(200);
  } finally {
    await issuer.close();
  }
  expect(stripe.subscriptionItemCalls).toMatchObject([
    { operation: "delete", id: itemId as string, params: { proration_behavior: "none" } },
  ]);
  expect(itemsOf(stripe.subscriptions.get(paid.subscriptionId) as StripeSubscription).meters).toEqual([]);
});

test("a change of interval in the portal reprices the meter item at the price of the new interval", async () => {
  const { s, who, paid, licenseId, meter } = await subscribedWithMeter({ minQuantity: 1 });
  const itemId = (await localSubscription(paid.subscriptionId)).meterItems[meter.id];
  const changed = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/licenses/${licenseId}/subscription/change`,
    { interval: "P1Y" },
    { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
  );
  expect(changed.status).toBe(200);
  const items = stripe.subscriptionUpdates.at(-1)?.params.items as Record<string, unknown>[];
  expect(items).toContainEqual({
    id: itemId,
    price_data: {
      currency: expect.any(String),
      unit_amount: 1920,
      recurring: { interval: "month", interval_count: 12 },
      product: (await meterRow(meter.id)).stripeProductIds[s.connectionId],
    },
  });
});
