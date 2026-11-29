import { beforeEach, expect, test } from "bun:test";
import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections, stripeEvents } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { addDays, addHours } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { mailsOf } from "../emails/testing/emails.fixtures.ts";
import { signWebhookPayload } from "../infra/stripe.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { runConcurrently, useHarness } from "../infra/testing.ts";
import { expireSwitchedOffSessions } from "../orders/orders.sessions.ts";
import { setConnectPlatform } from "../stripe-connections/stripe-connections.connect.ts";
import { sendSubscriptionEndingNotices } from "../subscriptions/subscriptions.notices.ts";
import { runDueSyncs, sweepSubscriptions } from "./stripe-events.sync.ts";
import {
  deliver,
  eventBody,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
  secretOf,
} from "./testing/stripe-events.fixtures.ts";

const harness = useHarness("stripe_events");
const random = seededRandom("stripe-events");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const world = () => new StripeWorld(stripe, `w${worlds++}x`);

async function licenseOf(id: string | null) {
  const [row] = await harness.db
    .select()
    .from(licenses)
    .where(eq(licenses.id, id ?? ""));
  if (!row) {
    throw new Error(`no license ${id}`);
  }
  return row;
}

async function subscriptionOf(stripeSubscriptionId: string) {
  const [row] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
  return row ?? null;
}

async function ok(response: Promise<{ status: number; text: string }>) {
  const answered = await response;
  expect([answered.status, answered.text]).toEqual([200, JSON.stringify({ received: true })]);
}

const monthly = (s: Shop, instances = 1) => ({ storePlanId: s.preset, interval: "P1M", instances });

test("a paid subscription checkout issues the license, its subscription and the key email in one step", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s, 2));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  const after = await orderRow(harness, order.id);
  expect(after).toMatchObject({ status: "paid", mismatchReason: null, stripeSubscriptionId: paid.subscriptionId });
  const license = await licenseOf(after.licenseId);
  const periodEnd = new Date(harness.clock.now().getTime() + paid.periodSeconds * 1000);
  expect(license).toMatchObject({
    status: "active",
    term: "subscription",
    planId: s.planId,
    paidThroughAt: periodEnd,
    contractEndsAt: addDays(periodEnd, 3),
  });
  const [overrides] = await harness.db
    .select()
    .from(licenseOverrides)
    .where(eq(licenseOverrides.licenseId, license.id));
  expect(overrides?.maxActivations).toBe(2);
  const local = await subscriptionOf(paid.subscriptionId);
  expect(local).toMatchObject({ status: "active", licenseId: license.id, kind: "license" });
  expect(local?.syncRequestedAt).not.toBeNull();
  const mails = await mailsOf(harness, s.vendorId);
  expect(mails).toHaveLength(2);
  const ready = mails.filter((mail) => mail.subject.includes("order is ready"));
  expect(ready).toHaveLength(1);
  expect(ready[0]?.text).toContain("$");
  expect(ready[0]?.html).not.toContain("Marquekey");
  expect((await eventsOf(harness, s.vendorId, "order.paid")).map((row) => row.data)).toMatchObject([
    { orderId: order.id, retried: false },
  ]);
  expect(await runDueSyncs(harness.deps)).toBe(1);
  expect((await subscriptionOf(paid.subscriptionId))?.syncRequestedAt).toBeNull();
});

test("the signature is checked on the raw body with the sealed secret and five minutes of tolerance", async () => {
  const s = await openShop(harness, random);
  const body = eventBody(
    { id: "evt_sig00001", type: "customer.subscription.updated", object: "sub_none" },
    harness.clock.now(),
  );
  const path = `/v1/stripe/webhook/${s.connectionId}`;
  const signed = (secret: string, at: Date, text = JSON.stringify(body)) => signWebhookPayload(secret, text, at);
  const secret = secretOf(stripe, s.connectionId);
  const send = (signature: string, connection = path) =>
    harness.request(null, "POST", connection, body, { headers: { "stripe-signature": signature } });
  expect((await send(signed("whsec_other", harness.clock.now()))).json).toMatchObject({
    code: "invalid_webhook_signature",
  });
  expect((await send(signed(secret, addHours(harness.clock.now(), -1)))).status).toBe(400);
  expect((await send(signed(secret, harness.clock.now(), `${JSON.stringify(body)} `))).status).toBe(400);
  expect((await send(signed(secret, harness.clock.now()), "/v1/stripe/webhook/stc_unknown0000")).status).toBe(400);
  expect((await send(signed(secret, harness.clock.now()))).status).toBe(200);
  const [seen] = await harness.db.select().from(stripeEvents).where(eq(stripeEvents.eventId, "evt_sig00001"));
  expect(seen).toMatchObject({ stripeConnectionId: s.connectionId, result: "ignored", vendorId: s.vendorId });
});

test("an event of the other livemode or of another connection changes nothing", async () => {
  const s = await openShop(harness, random);
  const other = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const event = { type: "checkout.session.completed", object: paid.sessionId };
  await ok(deliver(harness, stripe, s.connectionId, { ...event, id: w.id("evt"), livemode: true }));
  await ok(deliver(harness, stripe, other.connectionId, { ...event, id: w.id("evt") }));
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  const recorded = await harness.db
    .select()
    .from(stripeEvents)
    .where(eq(stripeEvents.stripeConnectionId, other.connectionId));
  expect(recorded.map((row) => row.result)).toEqual(["ignored"]);
});

interface Scenario {
  kind: "subscription" | "calculator" | "perpetual";
  instances: number;
  renewals: number;
  failsLast: boolean;
  cancels: boolean;
  disputes: boolean;
  refund: "none" | "partial" | "full";
}

function scenarios(count: number): Scenario[] {
  const pick = seededRandom("stripe-events:property");
  const n = (max: number) => pick.bytes(1).readUInt8(0) % max;
  return Array.from({ length: count }, () => ({
    kind: (["subscription", "calculator", "perpetual"] as const)[n(3)] ?? "subscription",
    instances: 1 + n(3),
    renewals: n(3),
    failsLast: n(3) === 0,
    cancels: n(4) === 0,
    disputes: n(4) === 0,
    refund: (["none", "partial", "full"] as const)[n(3)] ?? "none",
  }));
}

interface Delivery {
  id: string;
  type: string;
  object: string;
}

type World = ReturnType<typeof world>;

async function perpetualEvents(w: World, order: Awaited<ReturnType<typeof placeOrder>>, scenario: Scenario) {
  const events: Delivery[] = [];
  const add = (type: string, object: string) => events.push({ id: w.id("evt"), type, object });
  const paid = await w.payOnce(harness, order);
  add("checkout.session.completed", paid.sessionId);
  if (scenario.refund !== "none") {
    w.refund(paid.chargeId, scenario.refund === "full" ? undefined : 1000);
    add("charge.refunded", paid.chargeId);
  }
  if (scenario.disputes) {
    add("charge.dispute.created", w.dispute(paid.chargeId));
  }
  return events;
}

async function subscriptionEvents(w: World, order: Awaited<ReturnType<typeof placeOrder>>, scenario: Scenario) {
  const events: Delivery[] = [];
  const add = (type: string, object: string) => events.push({ id: w.id("evt"), type, object });
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  add("checkout.session.completed", paid.sessionId);
  add("customer.subscription.created", paid.subscriptionId);
  add("invoice.paid", paid.first.invoiceId);
  let lastCharge = paid.first.chargeId;
  for (let index = 0; index < scenario.renewals; index += 1) {
    const isFailed = scenario.failsLast && index === scenario.renewals - 1;
    const renewal = w.renew(paid.subscriptionId, order.amount, isFailed ? "open" : "paid");
    add(isFailed ? "invoice.payment_failed" : "invoice.paid", renewal.invoiceId);
    add("customer.subscription.updated", paid.subscriptionId);
    lastCharge = isFailed ? lastCharge : renewal.chargeId;
  }
  if (scenario.refund === "partial") {
    w.refund(lastCharge, 500);
    add("charge.refunded", lastCharge);
  }
  if (scenario.disputes) {
    add("charge.dispute.created", w.dispute(lastCharge));
    add("customer.subscription.updated", paid.subscriptionId);
  }
  const subscription = stripe.subscriptions.get(paid.subscriptionId);
  if (scenario.cancels && subscription) {
    subscription.cancel_at_period_end = true;
    add("customer.subscription.updated", paid.subscriptionId);
  }
  return events;
}

async function buildWorld(list: readonly Scenario[]) {
  const s = await openShop(harness, random);
  const w = world();
  const placed: { orderId: string; events: Delivery[] }[] = [];
  for (const scenario of list) {
    const who = await newBuyer(harness, s, random);
    const bodies = {
      perpetual: { storePlanId: s.preset, interval: "perpetual", instances: 1 },
      calculator: { features: ["reports"], interval: "P1M", instances: scenario.instances },
      subscription: monthly(s, scenario.instances),
    };
    const order = await placeOrder(harness, s, who, bodies[scenario.kind]);
    const events =
      scenario.kind === "perpetual"
        ? await perpetualEvents(w, order, scenario)
        : await subscriptionEvents(w, order, scenario);
    placed.push({ orderId: order.id, events });
  }
  return { s, placed };
}

async function project(orderIds: readonly string[]) {
  const out: unknown[] = [];
  for (const id of orderIds) {
    const order = await orderRow(harness, id);
    const license = order.licenseId ? await licenseOf(order.licenseId) : null;
    const local = order.stripeSubscriptionId ? await subscriptionOf(order.stripeSubscriptionId) : null;
    out.push({
      order: { status: order.status, mismatchReason: order.mismatchReason },
      license: license && {
        status: license.status,
        suspensionReason: license.suspensionReason,
        term: license.term,
        paidThroughAt: license.paidThroughAt?.toISOString() ?? null,
        contractEndsAt: license.contractEndsAt?.toISOString() ?? null,
      },
      subscription: local && {
        status: local.status,
        cancelAtPeriodEnd: local.cancelAtPeriodEnd,
        currentPeriodEnd: local.currentPeriodEnd?.toISOString() ?? null,
        lastPaymentError: local.lastPaymentError,
        syncRequestedAt: local.syncRequestedAt,
      },
    });
  }
  return out;
}

function shuffled<T>(items: readonly T[], seed: string): T[] {
  const pick = seededRandom(seed);
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = pick.bytes(4).readUInt32BE(0) % (index + 1);
    [out[index], out[other]] = [out[other] as T, out[index] as T];
  }
  return out;
}

async function settle(connectionId: string, pending: Delivery[]) {
  for (let round = 0; pending.length > 0 && round < 10; round += 1) {
    const failed: Delivery[] = [];
    for (const event of pending) {
      const response = await deliver(harness, stripe, connectionId, event);
      if (response.status !== 200) {
        expect(response.status).toBe(500);
        failed.push(event);
      }
    }
    pending.splice(0, pending.length, ...failed);
  }
  expect(pending).toEqual([]);
  await runDueSyncs(harness.deps);
}

test("repeated, out of order and concurrent events over 20 random orders end in the same state", async () => {
  const list = scenarios(20);
  const inOrder = await buildWorld(list);
  for (const { events } of inOrder.placed) {
    for (const event of events) {
      await ok(deliver(harness, stripe, inOrder.s.connectionId, event));
      await runDueSyncs(harness.deps);
    }
  }
  const expected = await project(inOrder.placed.map((item) => item.orderId));
  const shuffledWorld = await buildWorld(list);
  const repeated = shuffledWorld.placed.flatMap(({ events }) =>
    events.flatMap((event, index) => [event, ...(index % 2 === 0 ? [event] : [])]),
  );
  const failed: Delivery[] = [];
  for (const event of shuffled(repeated, "stripe-events:shuffle")) {
    const response = await deliver(harness, stripe, shuffledWorld.s.connectionId, event);
    if (response.status !== 200) {
      failed.push(event);
    }
  }
  await settle(shuffledWorld.s.connectionId, failed);
  expect(await project(shuffledWorld.placed.map((item) => item.orderId))).toEqual(expected);
  const concurrentWorld = await buildWorld(list);
  const all = shuffled(
    concurrentWorld.placed.flatMap(({ events }) => [...events, ...events]),
    "stripe-events:concurrent",
  );
  const results = await runConcurrently(all.length, (index) =>
    deliver(harness, stripe, concurrentWorld.s.connectionId, all[index] as Delivery),
  );
  const retried = all.filter((_, index) => {
    const result = results[index];
    return result?.status !== "fulfilled" || result.value.status !== 200;
  });
  await settle(concurrentWorld.s.connectionId, retried);
  expect(await project(concurrentWorld.placed.map((item) => item.orderId))).toEqual(expected);
  const kinds = new Set(expected.map((item) => JSON.stringify((item as { license: unknown }).license === null)));
  expect(kinds.has("false")).toBe(true);
}, 240_000);

async function subscribed(s: Shop) {
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  await runDueSyncs(harness.deps);
  const after = await orderRow(harness, order.id);
  return { w, order: after, paid, licenseId: after.licenseId as string };
}

test("a payment never reactivates a suspended license unless dunning suspended it", async () => {
  const s = await openShop(harness, random);
  const { w, paid, licenseId } = await subscribed(s);
  const owner = s.owner;
  expect((await harness.request(owner, "POST", `/v1/licenses/${licenseId}/suspend`)).status).toBe(200);
  const renewal = w.renew(paid.subscriptionId, 4900, "paid");
  await ok(
    deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "invoice.paid", object: renewal.invoiceId }),
  );
  await runDueSyncs(harness.deps);
  const manual = await licenseOf(licenseId);
  expect(manual).toMatchObject({ status: "suspended", suspensionReason: "manual" });
  expect(manual.paidThroughAt?.getTime()).toBe(
    (stripe.invoices.get(renewal.invoiceId)?.lines.data[0]?.period.end ?? 0) * 1000,
  );
  expect((await eventsOf(harness, s.vendorId, "license.renewed")).length).toBe(1);
});

test("with dunning.suspendAfterDays a past due subscription suspends and a later payment resumes it", async () => {
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ dunningSuspendAfterDays: 5 })
    .where(eq(storeSettings.productId, s.productId));
  const { w, paid, licenseId } = await subscribed(s);
  const license = await licenseOf(licenseId);
  const failed = w.renew(paid.subscriptionId, 4900, "open");
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "invoice.payment_failed",
      object: failed.invoiceId,
    }),
  );
  await runDueSyncs(harness.deps);
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({
    status: "past_due",
    lastPaymentError: "The payment failed.",
  });
  expect((await licenseOf(licenseId)).status).toBe("active");
  harness.clock.set(addDays(license.paidThroughAt as Date, 5));
  await sweepSubscriptions(harness.deps);
  expect(await licenseOf(licenseId)).toMatchObject({ status: "suspended", suspensionReason: "dunning" });
  const invoice = stripe.invoices.get(failed.invoiceId);
  const subscription = stripe.subscriptions.get(paid.subscriptionId);
  if (!invoice || !subscription) {
    throw new Error("missing objects");
  }
  invoice.status = "paid";
  subscription.status = "active";
  await ok(
    deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "invoice.paid", object: failed.invoiceId }),
  );
  await runDueSyncs(harness.deps);
  expect(await licenseOf(licenseId)).toMatchObject({ status: "active", suspensionReason: null });
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({
    lastPaymentError: null,
    lastPaymentFailedAt: null,
  });
});

test("a full refund of a perpetual suspends, a partial one records, a dispute suspends and cancels at period end", async () => {
  const s = await openShop(harness, random);
  const buy = async () => {
    const who = await newBuyer(harness, s, random);
    const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
    const w = world();
    const paid = await w.payOnce(harness, order);
    await ok(
      deliver(harness, stripe, s.connectionId, {
        id: w.id("evt"),
        type: "checkout.session.completed",
        object: paid.sessionId,
      }),
    );
    return { w, paid, order: await orderRow(harness, order.id) };
  };
  const partial = await buy();
  partial.w.refund(partial.paid.chargeId, 1000);
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: partial.w.id("evt"),
      type: "charge.refunded",
      object: partial.paid.chargeId,
    }),
  );
  expect((await licenseOf(partial.order.licenseId)).status).toBe("active");
  expect((await orderRow(harness, partial.order.id)).status).toBe("paid");
  const full = await buy();
  full.w.refund(full.paid.chargeId);
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: full.w.id("evt"),
      type: "charge.refunded",
      object: full.paid.chargeId,
    }),
  );
  expect(await licenseOf(full.order.licenseId)).toMatchObject({ status: "suspended", suspensionReason: "refund" });
  expect((await orderRow(harness, full.order.id)).status).toBe("refunded");
  const notices = await harness.db.select().from(notificationEvents).where(eq(notificationEvents.vendorId, s.vendorId));
  expect(notices.filter((row) => row.type === "payment.refunded")).toHaveLength(2);
  const { w, paid, licenseId } = await subscribed(s);
  const dispute = w.dispute(paid.first.chargeId);
  await ok(
    deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "charge.dispute.created", object: dispute }),
  );
  expect(await licenseOf(licenseId)).toMatchObject({ status: "suspended", suspensionReason: "dispute" });
  expect(stripe.subscriptionUpdates.filter((update) => update.id === paid.subscriptionId)).toMatchObject([
    { params: { cancel_at_period_end: true } },
  ]);
});

test("a charge refunded before the checkout event creates the perpetual license suspended", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  const w = world();
  const paid = await w.payOnce(harness, order);
  w.refund(paid.chargeId);
  const early = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "charge.refunded",
    object: paid.chargeId,
  });
  expect(early.status).toBe(500);
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  const after = await orderRow(harness, order.id);
  expect(after.status).toBe("refunded");
  expect(await licenseOf(after.licenseId)).toMatchObject({ status: "suspended", suspensionReason: "refund" });
});

test("a charged amount that differs is a final mismatch; a license that does not validate is retried", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const wrong = await placeOrder(harness, s, who, monthly(s));
  const w = world();
  const paidWrong = await w.paySubscription(harness, wrong, harness.clock.now(), { amount: wrong.amount - 1 });
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paidWrong.sessionId,
    }),
  );
  expect(await orderRow(harness, wrong.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "charge_mismatch",
    licenseId: null,
  });
  const denied = await harness.request(s.owner, "POST", `/v1/orders/${wrong.id}/retry`);
  expect(denied.json).toMatchObject({ code: "invalid_transition" });
  const other = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, other, monthly(s));
  const archive = (at: Date | null) => harness.db.update(plans).set({ archivedAt: at }).where(eq(plans.id, s.planId));
  await archive(harness.clock.now());
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  const mismatched = await orderRow(harness, order.id);
  expect(mismatched).toMatchObject({ status: "mismatch", mismatchReason: "plan_archived", licenseId: null });
  const notice = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, s.vendorId), eq(notificationEvents.type, "order.mismatch")));
  expect(notice.map((row) => row.data)).toContainEqual(
    expect.objectContaining({ orderId: order.id, isRetryable: true }),
  );
  const stillArchived = await harness.request(s.owner, "POST", `/v1/orders/${order.id}/retry`);
  expect(stillArchived.json).toMatchObject({ code: "plan_archived" });
  expect((await orderRow(harness, order.id)).status).toBe("mismatch");
  await archive(null);
  const retried = await harness.request(s.owner, "POST", `/v1/orders/${order.id}/retry`);
  expect(retried.status).toBe(200);
  expect(retried.json).toMatchObject({ id: order.id, status: "paid", isRetryable: false });
  const after = await orderRow(harness, order.id);
  expect(await licenseOf(after.licenseId)).toMatchObject({ status: "active", term: "subscription" });
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({ licenseId: after.licenseId });
  expect((await harness.request(s.owner, "POST", `/v1/orders/${order.id}/retry`)).status).toBe(409);
});

test("an API key of another product cannot retry, sync or cancel the order and subscription of this product", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const archive = (at: Date | null) => harness.db.update(plans).set({ archivedAt: at }).where(eq(plans.id, s.planId));
  await archive(harness.clock.now());
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  await archive(null);
  const before = await orderRow(harness, order.id);
  expect(before).toMatchObject({ status: "mismatch", mismatchReason: "plan_archived", licenseId: null });
  const live = await subscribed(s);
  const local = await subscriptionOf(live.paid.subscriptionId);
  expect(local).not.toBeNull();
  const keyOf = (productId: string) => ({
    ...s.owner,
    credential: "api_key" as const,
    scopes: ["store:read", "store:write"],
    productIds: [productId],
  });
  const other = keyOf("prod_otherproduct");
  const answers = await Promise.all([
    harness.request(other, "POST", `/v1/orders/${order.id}/retry`),
    harness.request(other, "POST", `/v1/subscriptions/${local?.id}/sync`),
    harness.request(other, "POST", `/v1/subscriptions/${local?.id}/cancel`, {}),
    harness.request(other, "GET", `/v1/orders/${order.id}`),
    harness.request(other, "GET", `/v1/subscriptions/${local?.id}`),
  ]);
  expect(answers.map((answer) => [answer.status, (answer.json as { code: string }).code])).toEqual([
    [404, "not_found"],
    [404, "not_found"],
    [404, "not_found"],
    [404, "not_found"],
    [404, "not_found"],
  ]);
  expect(await orderRow(harness, order.id)).toEqual(before);
  expect(await subscriptionOf(live.paid.subscriptionId)).toEqual(local);
  expect(stripe.subscriptionUpdates).toEqual([]);
  expect(stripe.canceledSubscriptions).toEqual([]);
  expect(dataOf(await harness.request(other, "GET", "/v1/orders"))).toEqual([]);
  const own = keyOf(s.productId);
  const shown = await harness.request(own, "GET", `/v1/orders/${order.id}`);
  expect([shown.status, shown.json]).toEqual([200, expect.objectContaining({ id: order.id, status: "mismatch" })]);
  const shownSubscription = await harness.request(own, "GET", `/v1/subscriptions/${local?.id}`);
  expect([shownSubscription.status, shownSubscription.json]).toEqual([200, expect.objectContaining({ id: local?.id })]);
  expect(dataOf(await harness.request(own, "GET", `/v1/orders?customerId=${before.customerId}`)).length).toBe(1);
  expect(dataOf(await harness.request(own, "GET", "/v1/orders?customerId=cus_missing")).length).toBe(0);
  expect(dataOf(await harness.request(own, "GET", "/v1/subscriptions?licenseId=lic_missing")).length).toBe(0);
  const retried = await harness.request(own, "POST", `/v1/orders/${order.id}/retry`);
  expect([retried.status, retried.json]).toEqual([200, expect.objectContaining({ id: order.id, status: "paid" })]);
  expect((await harness.request(own, "POST", `/v1/subscriptions/${local?.id}/sync`)).status).toBe(202);
});

test("Sync now queues a read; 24 hours of failures tell the owner; the daily sweep queues due subscriptions", async () => {
  const s = await openShop(harness, random);
  const { paid } = await subscribed(s);
  const local = await subscriptionOf(paid.subscriptionId);
  stripe.failing.set("read", () => true);
  const queued = await harness.request(s.owner, "POST", `/v1/subscriptions/${local?.id}/sync`);
  expect(queued.status).toBe(202);
  await runDueSyncs(harness.deps);
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({ syncAttempts: 1 });
  harness.clock.advance(25 * 3600 * 1000);
  await runDueSyncs(harness.deps);
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({ syncAttempts: 0, syncRequestedAt: null });
  expect((await eventsOf(harness, s.vendorId, "subscription.sync_failed")).length).toBe(1);
  stripe.failing.delete("read");
  const before = (await subscriptionOf(paid.subscriptionId))?.syncedAt;
  await sweepSubscriptions(harness.deps);
  expect((await subscriptionOf(paid.subscriptionId))?.syncedAt).toEqual(before as Date);
  harness.clock.set(addDays(local?.currentPeriodEnd as Date, 1));
  await sweepSubscriptions(harness.deps);
  expect(await subscriptionOf(paid.subscriptionId)).toMatchObject({
    syncRequestedAt: null,
    syncedAt: harness.clock.now(),
  });
});

test("reconnecting a connection queues the sync of its live subscriptions", async () => {
  const s = await openShop(harness, random);
  const { paid } = await subscribed(s);
  const response = await harness.request(s.owner, "POST", `/v1/stripe/connections/${s.connectionId}/reconnect`, {});
  expect(response.status).toBe(200);
  expect((await subscriptionOf(paid.subscriptionId))?.syncRequestedAt).not.toBeNull();
});

test("the Connect webhook of a mode routes by account and revokes the connection on deauthorization", async () => {
  const s = await openShop(harness, random);
  await setConnectPlatform(
    harness.deps,
    "test",
    JSON.stringify({ clientId: "ca_EventsClient0001", secretKey: `sk_test_Events${"e".repeat(20)}` }),
  );
  const endpoint = [...stripe.endpoints.values()].find((item) => item.isConnect);
  const connection = await makeStripeConnection(s.ctx, {
    kind: "connect",
    accountId: "acct_events00001",
    secretEnc: null,
    webhookSecretEnc: null,
  });
  const body = eventBody(
    { id: "evt_deauth0001", type: "account.application.deauthorized", object: "ca_x", account: "acct_events00001" },
    harness.clock.now(),
  );
  const send = (secret: string) =>
    harness.request(null, "POST", "/v1/stripe/connect-webhook/test", body, {
      headers: { "stripe-signature": signWebhookPayload(secret, JSON.stringify(body), harness.clock.now()) },
    });
  expect((await send("whsec_wrong")).status).toBe(400);
  expect((await send(endpoint?.secret ?? "")).status).toBe(200);
  const [row] = await harness.db.select().from(stripeConnections).where(eq(stripeConnections.id, connection.id));
  expect(row?.status).toBe("revoked");
  expect((await send(endpoint?.secret ?? "")).status).toBe(200);
  expect((await eventsOf(harness, s.vendorId, "stripe.connection_error")).length).toBe(1);
  const live = await harness.db.select().from(orders).where(eq(orders.vendorId, s.vendorId));
  expect(live).toEqual([]);
});

test("the dashboard lists orders and subscriptions of the mode, filtered by status and product", async () => {
  const s = await openShop(harness, random);
  const { paid } = await subscribed(s);
  const local = await subscriptionOf(paid.subscriptionId);
  const orderList = await harness.request(s.owner, "GET", "/v1/orders");
  expect(orderList.status).toBe(200);
  expect(dataOf(orderList)).toContainEqual(expect.objectContaining({ status: "paid", isRetryable: false }));
  const none = await harness.request(s.owner, "GET", "/v1/orders?status=mismatch");
  expect(dataOf(none)).toEqual([]);
  const subscriptionList = await harness.request(s.owner, "GET", `/v1/subscriptions?status=${local?.status}`);
  expect(dataOf(subscriptionList)).toContainEqual(
    expect.objectContaining({ id: local?.id, isSynced: true, kind: "license" }),
  );
  const other = await harness.request(s.owner, "GET", "/v1/subscriptions?productId=prod_nope");
  expect(dataOf(other)).toEqual([]);
});

function dataOf(response: { json: unknown }): unknown[] {
  return (response.json as { data: unknown[] }).data;
}

test("subscription_ending goes to the manager contacts a week before and on the last day, once each", async () => {
  const s = await openShop(harness, random);
  const { paid, licenseId } = await subscribed(s);
  const endsAt = addDays(harness.clock.now(), 20);
  await harness.db
    .update(subscriptions)
    .set({ cancelAtPeriodEnd: true, currentPeriodEnd: endsAt })
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  const endings = async () => (await mailsOf(harness, s.vendorId)).filter((mail) => mail.subject.includes("is ending"));
  expect(await sendSubscriptionEndingNotices(harness.deps)).toBe(0);
  harness.clock.advance(14 * 86_400_000);
  expect(await sendSubscriptionEndingNotices(harness.deps)).toBe(1);
  expect(await sendSubscriptionEndingNotices(harness.deps)).toBe(0);
  expect(await endings()).toHaveLength(1);
  harness.clock.advance(5.5 * 86_400_000);
  expect(await sendSubscriptionEndingNotices(harness.deps)).toBe(1);
  expect(await sendSubscriptionEndingNotices(harness.deps)).toBe(0);
  expect(await endings()).toHaveLength(2);
  expect((await licenseOf(licenseId)).status).toBe("active");
});

test("cancel at period end asks Stripe and keeps the license; cancel now ends the subscription; a support user cannot", async () => {
  const s = await openShop(harness, random);
  const first = await subscribed(s);
  const local = await subscriptionOf(first.paid.subscriptionId);
  const path = `/v1/subscriptions/${local?.id}/cancel`;
  const support = await harness.request({ ...s.owner, role: "support" }, "POST", path, {});
  expect(support.status).toBe(403);
  const later = await harness.request(s.owner, "POST", path, {});
  expect([later.status, later.json]).toEqual([
    200,
    expect.objectContaining({ status: "active", cancelAtPeriodEnd: true }),
  ]);
  expect(stripe.subscriptionUpdates.at(-1)).toMatchObject({
    id: first.paid.subscriptionId,
    params: { cancel_at_period_end: true },
  });
  expect((await licenseOf(first.licenseId)).status).toBe("active");
  expect((await eventsOf(harness, s.vendorId, "subscription.cancel_requested")).map((event) => event.data)).toEqual([
    { subscriptionId: local?.id, stripeSubscriptionId: first.paid.subscriptionId, atPeriodEnd: true },
  ]);
  const second = await subscribed(s);
  const other = await subscriptionOf(second.paid.subscriptionId);
  const now = await harness.request(s.owner, "POST", `/v1/subscriptions/${other?.id}/cancel`, { atPeriodEnd: false });
  expect([now.status, now.json]).toEqual([200, expect.objectContaining({ status: "canceled" })]);
  expect(stripe.canceledSubscriptions.map((entry) => entry.id)).toEqual([second.paid.subscriptionId]);
  expect((await eventsOf(harness, s.vendorId, "subscription.canceled")).length).toBe(1);
  const again = await harness.request(s.owner, "POST", `/v1/subscriptions/${other?.id}/cancel`, {});
  expect([again.status, (again.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  const elsewhere = await openShop(harness, random);
  const foreign = await harness.request(elsewhere.owner, "POST", path, {});
  expect(foreign.status).toBe(404);
});

test("customer emails carry no portal link while the portal is off", async () => {
  const linksIn = async (portalEnabled: boolean) => {
    const s = await openShop(harness, random);
    await harness.db
      .update(storeSettings)
      .set({ portalEnabled })
      .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
    const { paid } = await subscribed(s);
    await harness.db
      .update(subscriptions)
      .set({ cancelAtPeriodEnd: true, currentPeriodEnd: addDays(harness.clock.now(), 3) })
      .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
    await sendSubscriptionEndingNotices(harness.deps);
    const mails = await mailsOf(harness, s.vendorId);
    return {
      count: mails.length,
      withPortal: mails.filter((mail) => mail.text.includes("/portal/")).length,
      hasEnding: mails.some((mail) => mail.subject.includes("is ending")),
    };
  };
  const on = await linksIn(true);
  expect(on.hasEnding).toBe(true);
  expect(on.withPortal).toBeGreaterThan(0);
  const off = await linksIn(false);
  expect(off.hasEnding).toBe(true);
  expect(off.count).toBeGreaterThan(0);
  expect(off.withPortal).toBe(0);
});

test("canceling a subscription on a revoked or disconnected connection answers 409 and never calls Stripe", async () => {
  const s = await openShop(harness, random);
  const { paid } = await subscribed(s);
  const local = await subscriptionOf(paid.subscriptionId);
  const path = `/v1/subscriptions/${local?.id}/cancel`;
  const before = stripe.subscriptionUpdates.length;
  for (const status of ["revoked", "disconnected"] as const) {
    await harness.db
      .update(stripeConnections)
      .set(
        status === "revoked"
          ? { status }
          : { status, secretEnc: null, webhookSecretEnc: null, webhookEndpointId: null, disconnectedAt: new Date() },
      )
      .where(eq(stripeConnections.id, s.connectionId));
    const answer = await harness.request(s.owner, "POST", path, {});
    expect([answer.status, (answer.json as { code: string }).code]).toEqual([409, "store_not_configured"]);
  }
  expect(stripe.subscriptionUpdates.length).toBe(before);
  expect(stripe.canceledSubscriptions).toHaveLength(0);
});

test("a key Stripe rejects during a sync revokes the connection, turns checkout and links off and tells the owner", async () => {
  const s = await openShop(harness, random);
  const { paid } = await subscribed(s);
  await harness.db
    .update(storeSettings)
    .set({ paymentLinksEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  for (const key of stripe.keysSeen) {
    stripe.revoked.add(key);
  }
  const local = await subscriptionOf(paid.subscriptionId);
  expect((await harness.request(s.owner, "POST", `/v1/subscriptions/${local?.id}/sync`)).status).toBe(202);
  await runDueSyncs(harness.deps);
  const [connection] = await harness.db
    .select()
    .from(stripeConnections)
    .where(eq(stripeConnections.id, s.connectionId));
  expect([connection?.status, connection?.lastError]).toEqual(["revoked", "key_rejected"]);
  const [settings] = await harness.db
    .select()
    .from(storeSettings)
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  expect([settings?.checkoutEnabled, settings?.paymentLinksEnabled, settings?.storeEnabled]).toEqual([
    false,
    false,
    true,
  ]);
  expect((await eventsOf(harness, s.vendorId, "stripe.connection_error")).map((event) => event.data)).toMatchObject([
    { connectionId: s.connectionId, status: "revoked", reason: "key_rejected" },
  ]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, s.vendorId), eq(notificationEvents.type, "stripe.connection_lost")));
  expect(notices).toHaveLength(1);
});

test("turning checkout off expires the open sessions of store orders", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const off = await harness.request(s.owner, "PATCH", `/v1/store-settings/${s.productId}`, { checkoutEnabled: false });
  expect(off.status).toBe(200);
  await expireSwitchedOffSessions(harness.deps);
  expect(stripe.expiredSessions.map((entry) => entry.id)).toEqual([order.stripeCheckoutSessionId ?? ""]);
  expect((await orderRow(harness, order.id)).status).toBe("expired");
});

test("a paid session of another sale on the same account is ignored without reading the payment or canceling for its dispute", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  w.dispute(paid.first.chargeId);
  const session = stripe.sessions.get(paid.sessionId);
  if (!session) {
    throw new Error("no session");
  }
  session.metadata = { orderId: "ord_elsewhere00000000000000" };
  session.client_reference_id = "ord_elsewhere00000000000000";
  stripe.failing.set("read", (id) => id !== paid.sessionId);
  await ok(
    deliver(harness, stripe, s.connectionId, {
      id: w.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    }),
  );
  expect(stripe.subscriptionUpdates).toHaveLength(0);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  const [seen] = await harness.db
    .select()
    .from(stripeEvents)
    .where(eq(stripeEvents.stripeConnectionId, s.connectionId));
  expect(seen?.result).toBe("ignored");
});
