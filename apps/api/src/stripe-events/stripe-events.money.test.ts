import { beforeEach, expect, test } from "bun:test";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { paymentLinks } from "@marquekey/db/payment-links";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { stripeCancellations, subscriptions } from "@marquekey/db/subscriptions";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makePaymentProvider, makeProviderSubscription } from "@marquekey/db/testing/providers.factory";
import { addHours, addMinutes } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { runDueCancellations } from "./stripe-events.cancels.ts";
import { reconcileOrders } from "./stripe-events.reconcile.ts";
import { runDueSyncs } from "./stripe-events.sync.ts";
import {
  type Buyer,
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "./testing/stripe-events.fixtures.ts";

const harness = useHarness("stripe_money");
const random = seededRandom("stripe-money");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(async () => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  await harness.db.delete(stripeCancellations);
});

const world = () => new StripeWorld(stripe, `m${worlds++}x`);
const monthly = (s: Shop) => ({ storePlanId: s.preset, interval: "P1M", instances: 1 });

async function deliverOk(s: Shop, w: StripeWorld, type: string, object: string) {
  const response = await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type, object });
  expect(response.status).toBe(200);
}

async function licenseOf(id: string) {
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, id));
  if (!row) {
    throw new Error(`no license ${id}`);
  }
  return row;
}

async function subscribed(s: Shop, who: Buyer, body: Record<string, unknown> = monthly(s)) {
  const order = await placeOrder(harness, s, who, body);
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  await runDueSyncs(harness.deps);
  return {
    w,
    paid,
    order: await orderRow(harness, order.id),
    licenseId: (await orderRow(harness, order.id)).licenseId as string,
  };
}

async function setLocalStatus(stripeSubscriptionId: string, status: "active" | "canceled") {
  await harness.db
    .update(subscriptions)
    .set({ status })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
}

function stripeStatus(id: string) {
  const row = stripe.subscriptions.get(id);
  return row ? { status: row.status, cancelAtPeriodEnd: row.cancel_at_period_end } : null;
}

async function noticesOf(vendorId: string, type: string) {
  const rows = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, type)));
  return rows.map((row) => row.data as Record<string, unknown>);
}

async function enableLinks(s: Shop) {
  await harness.db
    .update(storeSettings)
    .set({ paymentLinksEnabled: true })
    .where(and(eq(storeSettings.vendorId, s.vendorId), eq(storeSettings.productId, s.productId)));
}

function linkBody(s: Shop, who: Buyer, licenseId: string, term: "fixed" | "perpetual") {
  return {
    customerId: who.customerId,
    contactEmail: who.email,
    planId: s.planId,
    licenseId,
    term,
    ...(term === "fixed" ? { interval: "P1Y" } : {}),
    amount: 120_000,
  };
}

async function openLink(s: Shop, who: Buyer, url: string) {
  const token = /\/pay\/(mk_pay_[A-Za-z0-9_-]+)$/.exec(url)?.[1] ?? "";
  const origin = `http://${s.host}`;
  return harness.request(null, "POST", `${origin}/v1/store/pay/${token}`, undefined, {
    headers: { origin, "x-store-mode": "test", cookie: who.cookie },
  });
}

test("a dispute or a full refund of a charge whose order never applied keeps the target license active", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, paid, licenseId } = await subscribed(s, who);
  const first = stripe.subscriptions.get(paid.subscriptionId);
  if (first) {
    first.status = "canceled";
  }
  await deliverOk(s, w, "customer.subscription.deleted", paid.subscriptionId);
  await runDueSyncs(harness.deps);
  const again = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  const second = await w.paySubscription(harness, again, harness.clock.now(), { amount: again.amount - 1 });
  await deliverOk(s, w, "checkout.session.completed", second.sessionId);
  expect(await orderRow(harness, again.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "charge_mismatch",
    licenseId,
  });
  await deliverOk(s, w, "charge.dispute.created", w.dispute(second.first.chargeId));
  expect(await licenseOf(licenseId)).toMatchObject({ status: "active", suspensionReason: null });
  w.refund(second.first.chargeId);
  await deliverOk(s, w, "charge.refunded", second.first.chargeId);
  expect(await licenseOf(licenseId)).toMatchObject({ status: "active", suspensionReason: null });
  expect((await orderRow(harness, again.id)).status).toBe("refunded");
  expect((await noticesOf(s.vendorId, "payment.disputed")).map((data) => data.isSuspended)).toEqual([false]);
  expect(await noticesOf(s.vendorId, "payment.refunded")).toHaveLength(1);
});

test("a full refund of a perpetual payment link that never applied leaves the license as it was", async () => {
  const s = await openShop(harness, random);
  await enableLinks(s);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  await setLocalStatus(paid.subscriptionId, "canceled");
  const created = await harness.request({ ...s.owner, role: "sales" }, "POST", "/v1/payment-links", {
    ...linkBody(s, who, licenseId, "perpetual"),
  });
  expect(created.status).toBe(201);
  expect((await openLink(s, who, (created.json as { url: string }).url)).status).toBe(200);
  await setLocalStatus(paid.subscriptionId, "active");
  const [link] = await harness.db.select().from(paymentLinks).where(eq(paymentLinks.vendorId, s.vendorId));
  const order = await orderRow(harness, link?.orderId ?? "");
  const w = world();
  const once = await w.payOnce(harness, order);
  await deliverOk(s, w, "checkout.session.completed", once.sessionId);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "mismatch", mismatchReason: "live_subscription" });
  w.refund(once.chargeId);
  await deliverOk(s, w, "charge.refunded", once.chargeId);
  expect(await licenseOf(licenseId)).toMatchObject({ status: "active", term: "subscription", suspensionReason: null });
});

test("a license billed by a payment provider refuses a payment link and a checkout; a payment that arrives is a mismatch", async () => {
  const s = await openShop(harness, random);
  await enableLinks(s);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  await setLocalStatus(paid.subscriptionId, "canceled");
  const sales = { ...s.owner, role: "sales" as const };
  const created = await harness.request(sales, "POST", "/v1/payment-links", linkBody(s, who, licenseId, "fixed"));
  expect(created.status).toBe(201);
  expect((await openLink(s, who, (created.json as { url: string }).url)).status).toBe(200);
  const later = await harness.request(sales, "POST", "/v1/payment-links", linkBody(s, who, licenseId, "fixed"));
  expect(later.status).toBe(201);
  const provider = await makePaymentProvider(s.ctx);
  await makeProviderSubscription(s.ctx, { provider, license: await licenseOf(licenseId) });
  const before = await licenseOf(licenseId);
  const refused = await harness.request(sales, "POST", "/v1/payment-links", linkBody(s, who, licenseId, "fixed"));
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, "subscription_active"]);
  const refusedOpen = await openLink(s, who, (later.json as { url: string }).url);
  expect([refusedOpen.status, (refusedOpen.json as { code: string }).code]).toEqual([409, "subscription_active"]);
  const checkout = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/store/${s.slug}/checkout`,
    { ...monthly(s), targetLicenseId: licenseId },
    { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
  );
  expect([checkout.status, (checkout.json as { code: string }).code]).toEqual([409, "subscription_active"]);
  const [link] = await harness.db
    .select()
    .from(paymentLinks)
    .where(
      and(
        eq(paymentLinks.vendorId, s.vendorId),
        eq(paymentLinks.id, (created.json as { paymentLink: { id: string } }).paymentLink.id),
      ),
    );
  const order = await orderRow(harness, link?.orderId ?? "");
  const w = world();
  await deliverOk(s, w, "checkout.session.completed", (await w.payOnce(harness, order)).sessionId);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "mismatch", mismatchReason: "live_subscription" });
  const after = await licenseOf(licenseId);
  expect([after.term, after.revision, after.contractEndsAt]).toEqual([
    before.term,
    before.revision,
    before.contractEndsAt,
  ]);
  const [commercial] = await harness.db
    .select({ channel: licenseCommercial.channel })
    .from(licenseCommercial)
    .where(eq(licenseCommercial.licenseId, licenseId));
  expect(commercial?.channel).toBe("store");
});

test("a fixed or perpetual payment link on a license with a live subscription is refused; a payment that arrives is a mismatch", async () => {
  const s = await openShop(harness, random);
  await enableLinks(s);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  for (const term of ["fixed", "perpetual"] as const) {
    const refused = await harness.request(
      { ...s.owner, role: "sales" },
      "POST",
      "/v1/payment-links",
      linkBody(s, who, licenseId, term),
    );
    expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, "subscription_active"]);
  }
  await setLocalStatus(paid.subscriptionId, "canceled");
  const created = await harness.request(
    { ...s.owner, role: "sales" },
    "POST",
    "/v1/payment-links",
    linkBody(s, who, licenseId, "fixed"),
  );
  expect(created.status).toBe(201);
  const url = (created.json as { url: string }).url;
  await setLocalStatus(paid.subscriptionId, "active");
  const refusedOpen = await openLink(s, who, url);
  expect([refusedOpen.status, (refusedOpen.json as { code: string }).code]).toEqual([409, "subscription_active"]);
  await setLocalStatus(paid.subscriptionId, "canceled");
  expect((await openLink(s, who, url)).status).toBe(200);
  await setLocalStatus(paid.subscriptionId, "active");
  const before = await licenseOf(licenseId);
  const [link] = await harness.db.select().from(paymentLinks).where(eq(paymentLinks.vendorId, s.vendorId));
  const order = await orderRow(harness, link?.orderId ?? "");
  const w = world();
  await deliverOk(s, w, "checkout.session.completed", (await w.payOnce(harness, order)).sessionId);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "mismatch", mismatchReason: "live_subscription" });
  const after = await licenseOf(licenseId);
  expect([after.term, after.revision, after.contractEndsAt]).toEqual([
    before.term,
    before.revision,
    before.contractEndsAt,
  ]);
  const [commercial] = await harness.db
    .select({ channel: licenseCommercial.channel })
    .from(licenseCommercial)
    .where(eq(licenseCommercial.licenseId, licenseId));
  expect(commercial?.channel).toBe("store");
  expect(stripeStatus(paid.subscriptionId)).toEqual({ status: "active", cancelAtPeriodEnd: false });
  expect((await eventsOf(harness, s.vendorId, "payment_link.paid")).length).toBe(0);
  const reopened = await openLink(s, who, url);
  expect([reopened.status, (reopened.json as { status: string }).status]).toEqual([200, "paid"]);
});

async function revoke(s: Shop, licenseId: string) {
  const response = await harness.request(s.owner, "POST", `/v1/licenses/${licenseId}/revoke`);
  expect(response.status).toBe(200);
}

test("revoking a store license cancels its Stripe subscription at once through the queue", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  await revoke(s, licenseId);
  expect(stripeStatus(paid.subscriptionId)).toEqual({ status: "active", cancelAtPeriodEnd: false });
  expect(await runDueCancellations(harness.deps)).toBe(1);
  expect(stripeStatus(paid.subscriptionId)?.status).toBe("canceled");
  expect(stripe.canceledSubscriptions.map((row) => row.id)).toEqual([paid.subscriptionId]);
  expect(await harness.db.select().from(stripeCancellations)).toHaveLength(0);
  await runDueSyncs(harness.deps);
  const [local] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  expect(local?.status).toBe("canceled");
  const requested = await eventsOf(harness, s.vendorId, "subscription.cancel_requested");
  expect(requested.map((row) => row.data)).toMatchObject([
    { stripeSubscriptionId: paid.subscriptionId, reason: "license_revoked", atPeriodEnd: false },
  ]);
});

test("a cancellation Stripe refuses is retried with backoff and tells the owner when it gives up", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  stripe.failing.set("cancelSubscription", () => true);
  await revoke(s, licenseId);
  await runDueCancellations(harness.deps);
  const [queued] = await harness.db.select().from(stripeCancellations);
  expect(queued).toMatchObject({ attempts: 1, stripeSubscriptionId: paid.subscriptionId });
  expect(await runDueCancellations(harness.deps)).toBe(0);
  harness.clock.set(addMinutes(harness.clock.now(), 5));
  await runDueCancellations(harness.deps);
  expect((await harness.db.select().from(stripeCancellations))[0]?.attempts).toBe(2);
  harness.clock.set(addHours(harness.clock.now(), 25));
  await runDueCancellations(harness.deps);
  expect(await harness.db.select().from(stripeCancellations)).toHaveLength(0);
  expect(await noticesOf(s.vendorId, "subscription.cancel_failed")).toMatchObject([
    { stripeSubscriptionId: paid.subscriptionId, licenseId },
  ]);
  expect(stripeStatus(paid.subscriptionId)?.status).toBe("active");
});

test("the second subscription of a live_subscription mismatch and the one of a charged amount that differs are canceled", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { paid, licenseId } = await subscribed(s, who);
  await setLocalStatus(paid.subscriptionId, "canceled");
  const again = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  await setLocalStatus(paid.subscriptionId, "active");
  const w = world();
  const duplicate = await w.paySubscription(harness, again, harness.clock.now());
  await deliverOk(s, w, "checkout.session.completed", duplicate.sessionId);
  expect(await orderRow(harness, again.id)).toMatchObject({ status: "mismatch", mismatchReason: "live_subscription" });
  const other = await newBuyer(harness, s, random);
  const wrong = await placeOrder(harness, s, other, monthly(s));
  const paidWrong = await w.paySubscription(harness, wrong, harness.clock.now(), { amount: wrong.amount - 1 });
  await deliverOk(s, w, "checkout.session.completed", paidWrong.sessionId);
  expect(await orderRow(harness, wrong.id)).toMatchObject({ status: "mismatch", mismatchReason: "charge_mismatch" });
  expect(
    (await noticesOf(s.vendorId, "order.mismatch")).map((data) => [data.orderId, data.isSubscriptionCanceled]).sort(),
  ).toEqual(
    [
      [again.id, true],
      [wrong.id, true],
    ].sort(),
  );
  expect(stripe.canceledSubscriptions).toHaveLength(0);
  expect(await runDueCancellations(harness.deps)).toBe(2);
  expect(stripeStatus(duplicate.subscriptionId)?.status).toBe("canceled");
  expect(stripeStatus(paidWrong.subscriptionId)?.status).toBe("canceled");
  expect(stripeStatus(paid.subscriptionId)?.status).toBe("active");
  expect((await licenseOf(licenseId)).status).toBe("active");
});

async function licensesOf(customerId: string) {
  return harness.db.select().from(licenses).where(eq(licenses.customerId, customerId));
}

test("a paid checkout whose event never arrives is completed by the reconcile job once; a late event is ignored", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, monthly(s));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await reconcileOrders(harness.deps);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  const expiresAt = expiryOf(order);
  harness.clock.set(addMinutes(expiresAt, 29));
  await reconcileOrders(harness.deps);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  harness.clock.set(addMinutes(expiresAt, 31));
  await reconcileOrders(harness.deps);
  expect((await orderRow(harness, order.id)).status).toBe("paid");
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  await reconcileOrders(harness.deps);
  expect(await licensesOf(who.customerId)).toHaveLength(1);
  expect(await eventsOf(harness, s.vendorId, "order.paid")).toHaveLength(1);
});

function expiryOf(order: { terms: Record<string, unknown> }) {
  return new Date((order.terms as { checkout: { expiresAt: string } }).checkout.expiresAt);
}

test("the reconcile job expires an order whose session expired and marks one of a disconnected connection", async () => {
  const s = await openShop(harness, random);
  const order = await placeOrder(harness, s, await newBuyer(harness, s, random), monthly(s));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const session = stripe.sessions.get(paid.sessionId);
  if (session) {
    session.status = "expired";
    session.payment_status = "unpaid";
  }
  const gone = await openShop(harness, random);
  const stranded = await placeOrder(harness, gone, await newBuyer(harness, gone, random), monthly(gone));
  await harness.db
    .update(stripeConnections)
    .set({
      status: "disconnected",
      secretEnc: null,
      webhookSecretEnc: null,
      webhookEndpointId: null,
      disconnectedAt: harness.clock.now(),
    })
    .where(eq(stripeConnections.id, gone.connectionId));
  harness.clock.set(addMinutes(expiryOf(stranded), 31));
  await reconcileOrders(harness.deps);
  expect((await orderRow(harness, order.id)).status).toBe("expired");
  expect(await orderRow(harness, stranded.id)).toMatchObject({
    status: "mismatch",
    mismatchReason: "stripe_disconnected",
  });
  expect(await noticesOf(gone.vendorId, "order.mismatch")).toMatchObject([
    { orderId: stranded.id, reason: "stripe_disconnected", isRetryable: false },
  ]);
});

async function endedSubscription(s: Shop, who: Buyer) {
  const { w, paid, licenseId } = await subscribed(s, who);
  const first = stripe.subscriptions.get(paid.subscriptionId);
  if (first) {
    first.status = "canceled";
  }
  await deliverOk(s, w, "customer.subscription.deleted", paid.subscriptionId);
  await runDueSyncs(harness.deps);
  return { w, licenseId };
}

test("a payment of an order that expired while its event was late is fulfilled when the license is free", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, licenseId } = await endedSubscription(s, who);
  const first = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  const paid = await w.paySubscription(harness, first, harness.clock.now());
  harness.clock.set(addMinutes(expiryOf(first), 1));
  const second = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  expect((await orderRow(harness, first.id)).status).toBe("expired");
  await harness.db.update(orders).set({ status: "expired" }).where(eq(orders.id, second.id));
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  expect(await orderRow(harness, first.id)).toMatchObject({ status: "paid", licenseId });
  expect(await licensesOf(who.customerId)).toHaveLength(1);
});

test("a late payment of an expired order whose license another order took is a late_payment mismatch", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, licenseId } = await endedSubscription(s, who);
  const first = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  const paid = await w.paySubscription(harness, first, harness.clock.now());
  harness.clock.set(addMinutes(expiryOf(first), 1));
  const second = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  expect(await orderRow(harness, first.id)).toMatchObject({ status: "mismatch", mismatchReason: "late_payment" });
  expect((await orderRow(harness, second.id)).status).toBe("pending");
  expect(await noticesOf(s.vendorId, "order.mismatch")).toMatchObject([
    { orderId: first.id, reason: "late_payment", isRetryable: true },
  ]);
  const [stored] = await harness.db
    .select()
    .from(stripeCancellations)
    .where(eq(stripeCancellations.stripeSubscriptionId, paid.subscriptionId));
  expect(stored).toBeUndefined();
});

test("a dispute on a renewal waiting for Retry is kept: Retry renews the license suspended and its subscription stops", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, licenseId } = await endedSubscription(s, who);
  const first = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  const paid = await w.paySubscription(harness, first, harness.clock.now());
  harness.clock.set(addMinutes(expiryOf(first), 1));
  await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  expect(await orderRow(harness, first.id)).toMatchObject({ status: "mismatch", mismatchReason: "late_payment" });
  const updatesBefore = stripe.subscriptionUpdates.length;
  await deliverOk(s, w, "charge.dispute.created", w.dispute(paid.first.chargeId));
  expect(stripe.subscriptionUpdates.slice(updatesBefore).map((update) => [update.id, update.params])).toEqual([
    [paid.subscriptionId, { cancel_at_period_end: true }],
  ]);
  const retried = await harness.request(s.owner, "POST", `/v1/orders/${first.id}/retry`);
  expect([retried.status, retried.status < 300 ? "" : retried.text]).toEqual([200, ""]);
  expect(await orderRow(harness, first.id)).toMatchObject({ status: "paid" });
  expect(await licenseOf(licenseId)).toMatchObject({ status: "suspended", suspensionReason: "dispute" });
});

test("disconnecting Stripe expires the open checkouts first, and refuses while one is already paid", async () => {
  const s = await openShop(harness, random);
  const open = await placeOrder(harness, s, await newBuyer(harness, s, random), monthly(s));
  const settled = await placeOrder(harness, s, await newBuyer(harness, s, random), monthly(s));
  const w = world();
  await w.paySubscription(harness, settled, harness.clock.now());
  const path = `/v1/stripe/connections/${s.connectionId}`;
  const refused = await harness.request(s.owner, "DELETE", path);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "stripe_in_use", orders: [{ id: settled.id }] });
  const [connection] = await harness.db
    .select()
    .from(stripeConnections)
    .where(eq(stripeConnections.id, s.connectionId));
  expect(connection?.status).toBe("active");
  expect(stripe.expiredSessions.map((row) => row.id)).toEqual([open.stripeCheckoutSessionId ?? ""]);
  await deliverOk(s, w, "checkout.session.completed", settled.stripeCheckoutSessionId ?? "");
  const response = await harness.request(s.owner, "DELETE", `${path}?force=true&confirm=${connection?.accountId}`);
  expect(response.status).toBe(200);
  expect((await orderRow(harness, open.id)).status).toBe("expired");
  expect((await orderRow(harness, settled.id)).status).toBe("paid");
});

test("the revenue report counts a store subscription with paid support once and the yearly support of a perpetual by month", async () => {
  const s = await openShop(harness, random);
  const listed = await harness.request(s.owner, "GET", `/v1/support-levels?productId=${s.productId}`);
  const levels = (listed.json as { data: { id: string; slug: string }[] }).data;
  const priority = levels.find((level) => level.slug === "priority");
  await harness.request(s.owner, "PATCH", `/v1/support-levels/${priority?.id}`, { monthlyAmount: 1000 });
  const who = await newBuyer(harness, s, random);
  const { order } = await subscribed(s, who, { ...monthly(s), supportLevel: "priority" });
  const revenue = async () =>
    (
      (await harness.request(s.owner, "GET", `/v1/reports/revenue?productId=${s.productId}`)).json as {
        totals: { mrr: number; arr: number }[];
      }
    ).totals[0];
  expect(order.amount).toBe(5900);
  expect(await revenue()).toMatchObject({ mrr: 5900, arr: 70_800 });
  const buyer = await newBuyer(harness, s, random);
  const perpetual = await placeOrder(harness, s, buyer, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  const w = world();
  await deliverOk(s, w, "checkout.session.completed", (await w.payOnce(harness, perpetual)).sessionId);
  const licenseId = (await orderRow(harness, perpetual.id)).licenseId as string;
  const origin = `http://${s.host}`;
  const started = await harness.request(
    null,
    "POST",
    `${origin}/v1/portal/licenses/${licenseId}/support`,
    { supportLevel: "priority" },
    { headers: { origin, cookie: buyer.cookie } },
  );
  expect(started.status).toBe(200);
  const support = await orderRow(harness, (started.json as { orderId: string }).orderId);
  await deliverOk(
    s,
    w,
    "checkout.session.completed",
    (await w.paySubscription(harness, support, harness.clock.now())).sessionId,
  );
  expect(await revenue()).toMatchObject({
    arr: 70_800 + support.amount,
    mrr: Math.round((70_800 + support.amount) / 12),
  });
});

test("an order expired locally by a newer checkout whose payment event never arrives is settled by the reconcile job", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, licenseId } = await endedSubscription(s, who);
  const first = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  await w.paySubscription(harness, first, harness.clock.now());
  harness.clock.set(addMinutes(expiryOf(first), 1));
  const second = await placeOrder(harness, s, who, { ...monthly(s), targetLicenseId: licenseId });
  expect((await orderRow(harness, first.id)).terms).toMatchObject({ unconfirmedExpiry: true });
  harness.clock.set(addMinutes(expiryOf(second), 31));
  await harness.db.update(orders).set({ status: "expired" }).where(eq(orders.id, second.id));
  await reconcileOrders(harness.deps);
  const settled = await orderRow(harness, first.id);
  expect(settled).toMatchObject({ status: "paid", licenseId });
  expect((settled.terms as Record<string, unknown>).unconfirmedExpiry).toBeUndefined();
  await reconcileOrders(harness.deps);
  expect(await eventsOf(harness, s.vendorId, "order.paid")).toHaveLength(2);
});
