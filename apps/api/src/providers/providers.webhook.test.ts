import { beforeEach, expect, test } from "bun:test";
import { contacts, customers } from "@marquekey/db/customers";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { paymentProviders, providerEvents, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { makeProviderMapping } from "@marquekey/db/testing/providers.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { mailsOf } from "../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { purchaseToken } from "../provider-purchases/provider-purchases.service.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { type FakeEventBody, FakeProviderWorld, type FakePurchase } from "./providers.fake.ts";
import { sweepProviders } from "./providers.sync.ts";

const harness = useHarness("providers_webhook");
const SECRET = "whsec_providers_webhook";
const MONTH_DAYS = 30;
let fake: FakeProviderWorld;
let serial = 0;

beforeEach(() => {
  fake = new FakeProviderWorld();
  harness.deps.providers = fake;
});

const next = (label: string) => {
  serial += 1;
  return `${label}_${String(serial).padStart(6, "0")}`;
};

async function shop(options: { perpetual?: boolean; environmentMode?: "test" | "live" } = {}) {
  const setup = await withRoot(harness, options.environmentMode ?? "test");
  const { owner, scope } = setup;
  const ctx = fixtureContextOf(harness, "providers_webhook", { ...scope });
  const apiKey = next("wk_key");
  fake.addAccount(apiKey, {
    label: "Acme Inc",
    environment: owner.mode === "live" ? "production" : "sandbox",
  });
  const connected = await harness.request(owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey,
    webhookSecret: SECRET,
  });
  expect(connected.status).toBe(201);
  const providerId = (connected.json as { id: string }).id;
  const [provider] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, providerId));
  if (!provider) {
    throw new Error("no provider");
  }
  const plan = await makePlan(ctx, { maxActivations: 5 });
  await makePlanEntitlement(ctx, { plan });
  const externalRef = next("pri");
  const mapping = await makeProviderMapping(ctx, {
    provider,
    plan,
    externalRef,
    interval: options.perpetual ? null : "P1M",
    perpetual: options.perpetual ?? false,
    instances: 2,
  });
  return { ...setup, ctx, provider, plan, mapping, externalRef, path: `/v1/providers/${providerId}` };
}

type Shop = Awaited<ReturnType<typeof shop>>;

function subscribed(s: Shop, patch: Partial<FakePurchase> = {}): FakePurchase {
  const at = harness.clock.now();
  const purchaseRef = next("sub");
  return fake.put({
    purchaseRef,
    externalRef: s.externalRef,
    quantity: 1,
    isPaid: true,
    purchasedAt: at,
    buyer: { email: `${purchaseRef}@example.com`, name: "Ada Buyer" },
    amount: 2_900,
    currency: "USD",
    refundedAmount: 0,
    isFullyRefunded: false,
    isDisputed: false,
    token: undefined,
    subscription: {
      id: purchaseRef,
      customerId: `ctm_${purchaseRef}`,
      status: "active",
      periodEnd: addDays(at, MONTH_DAYS),
      cancelAtPeriodEnd: false,
    },
    ...patch,
  });
}

function oneTime(s: Shop, patch: Partial<FakePurchase> = {}): FakePurchase {
  return subscribed(s, { subscription: null, amount: 19_900, ...patch });
}

function eventOf(purchase: { purchaseRef: string }, type = "transaction.completed", id = next("evt")): FakeEventBody {
  return { id, type, object: { kind: "transaction", id: `${purchase.purchaseRef}/${type}` } };
}

function post(s: Shop, event: FakeEventBody, at = harness.clock.now(), secret = SECRET) {
  const signed = fake.signed(secret, event, at);
  return harness.request(null, "POST", `${s.path}/webhook`, event, { headers: signed.headers });
}

async function deliver(s: Shop, event: FakeEventBody) {
  const answer = await post(s, event);
  expect([answer.status, answer.json]).toEqual([200, { received: true }]);
}

async function orderOf(s: Shop, purchaseRef: string) {
  const [row] = await harness.db
    .select()
    .from(orders)
    .where(and(eq(orders.providerId, s.provider.id), eq(orders.externalPurchaseRef, purchaseRef)));
  return row ?? null;
}

async function licenseOf(id: string | null | undefined) {
  const [row] = await harness.db
    .select()
    .from(licenses)
    .where(eq(licenses.id, id ?? ""));
  if (!row) {
    throw new Error(`no license ${id}`);
  }
  return row;
}

async function licenseOfPurchase(s: Shop, purchaseRef: string) {
  return licenseOf((await orderOf(s, purchaseRef))?.licenseId);
}

const licensesOf = (s: Shop) => harness.db.select().from(licenses).where(eq(licenses.vendorId, s.scope.vendorId));
const ordersOf = (s: Shop) => harness.db.select().from(orders).where(eq(orders.providerId, s.provider.id));
const eventRows = (s: Shop) =>
  harness.db.select().from(providerEvents).where(eq(providerEvents.providerId, s.provider.id));

async function noticesOf(s: Shop, type: string) {
  return harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, s.scope.vendorId), eq(notificationEvents.type, type)));
}

async function pendingOrder(
  s: Shop,
  values: { customerId: string; licenseId?: string; status?: "pending" | "expired"; kind?: "perpetual" },
) {
  const at = harness.clock.now();
  const id = `ord_${next("01J").padEnd(26, "0")}`;
  await harness.db.insert(orders).values({
    id,
    vendorId: s.scope.vendorId,
    productId: s.scope.productId,
    mode: s.scope.mode,
    kind: values.kind ?? "subscription",
    customerId: values.customerId,
    licenseId: values.licenseId ?? null,
    providerId: s.provider.id,
    terms: { request: { instance: "jkt_x" }, checkout: { expiresAt: at.toISOString() } },
    amount: 0,
    currency: "usd",
    status: values.status ?? "pending",
    createdAt: at,
    updatedAt: at,
  });
  return id;
}

test("the first payment creates the customer, the order, the license and the key email", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  await deliver(s, eventOf(purchase));
  const order = await orderOf(s, purchase.purchaseRef);
  expect(order).toMatchObject({ status: "paid", kind: "subscription", amount: 2_900, currency: "usd" });
  const license = await licenseOf(order?.licenseId);
  const periodEnd = addDays(harness.clock.now(), MONTH_DAYS);
  expect(license).toMatchObject({
    status: "active",
    term: "subscription",
    planId: s.plan.id,
    paidThroughAt: periodEnd,
    contractEndsAt: addDays(periodEnd, 3),
  });
  const [commercial] = await harness.db
    .select()
    .from(licenseCommercial)
    .where(eq(licenseCommercial.licenseId, license.id));
  expect(commercial).toMatchObject({ channel: "provider", providerId: s.provider.id, priceAmount: 2_900 });
  const [contact] = await harness.db
    .select()
    .from(contacts)
    .where(eq(contacts.customerId, order?.customerId ?? ""));
  expect(contact).toMatchObject({ email: purchase.buyer.email, name: "Ada Buyer" });
  const [subscription] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(subscription).toMatchObject({
    licenseId: license.id,
    status: "active",
    externalCustomerId: `ctm_${purchase.purchaseRef}`,
  });
  expect((await mailsOf(harness, s.scope.vendorId)).map((mail) => mail.to)).toEqual([
    purchase.buyer.email,
    purchase.buyer.email,
  ]);
  expect(await eventRows(s)).toMatchObject([
    { result: "applied", purchaseRef: purchase.purchaseRef, amount: 2_900, currency: "usd" },
  ]);
  const [created] = await eventsOf(harness, s.scope.vendorId, "license.created");
  expect(created?.data).toMatchObject({ channel: "provider", providerId: s.provider.id });
});

test("the quantity bought multiplies the instances of the mapping and an existing customer is reused", async () => {
  const s = await shop();
  const first = subscribed(s, { quantity: 3 });
  await deliver(s, eventOf(first));
  const second = subscribed(s, { buyer: { email: first.buyer.email.toUpperCase(), name: null } });
  await deliver(s, eventOf(second));
  const rows = await ordersOf(s);
  expect(new Set(rows.map((row) => row.customerId)).size).toBe(1);
  const all = await harness.db.select().from(customers).where(eq(customers.vendorId, s.scope.vendorId));
  expect(all).toHaveLength(1);
});

test("three events of one purchase in parallel create one order, one license and one key email", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const answers = await Promise.all([
    post(s, eventOf(purchase, "subscription.created")),
    post(s, eventOf(purchase, "transaction.completed")),
    post(s, eventOf(purchase, "subscription.updated")),
  ]);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
  expect(await ordersOf(s)).toHaveLength(1);
  expect(await licensesOf(s)).toHaveLength(1);
  expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  const events = await eventRows(s);
  expect(events.map((row) => row.result)).toEqual(["applied", "applied", "applied"]);
  expect(events.filter((row) => row.amount !== null)).toHaveLength(1);
});

test("the same event delivered in parallel is applied once", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const event = eventOf(purchase);
  await Promise.all([post(s, event), post(s, event), post(s, event), post(s, event)]);
  expect(await eventRows(s)).toHaveLength(1);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("two purchases of a new buyer in parallel share one customer", async () => {
  const s = await shop();
  const first = subscribed(s);
  const second = subscribed(s, { buyer: first.buyer });
  await Promise.all([post(s, eventOf(first)), post(s, eventOf(second))]);
  expect(await licensesOf(s)).toHaveLength(2);
  expect(await harness.db.select().from(customers).where(eq(customers.vendorId, s.scope.vendorId))).toHaveLength(1);
});

test("an event without its own id is deduplicated by the sha256 of its body", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const event: FakeEventBody = { type: "order_created", object: { kind: "order", id: purchase.purchaseRef } };
  await deliver(s, event);
  await deliver(s, event);
  expect(await eventRows(s)).toHaveLength(1);
  expect(fake.reads).toBe(1);
});

test("repeated and out of order events end in the same state", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  fake.change(purchase.purchaseRef, {
    subscription: { ...(purchase.subscription as NonNullable<FakePurchase["subscription"]>), cancelAtPeriodEnd: true },
  });
  const canceled = eventOf(purchase, "subscription.updated");
  await deliver(s, canceled);
  await deliver(s, eventOf(purchase, "transaction.completed"));
  await deliver(s, canceled);
  const [subscription] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(subscription?.cancelAtPeriodEnd).toBe(true);
  expect(await eventRows(s)).toHaveLength(2);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("a read older than the one already applied changes nothing", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const start = harness.clock.now();
  harness.clock.advance(60_000);
  await deliver(s, eventOf(purchase));
  const before = await licenseOfPurchase(s, purchase.purchaseRef);
  harness.clock.set(start);
  fake.change(purchase.purchaseRef, {
    subscription: {
      ...(purchase.subscription as NonNullable<FakePurchase["subscription"]>),
      periodEnd: addDays(start, 400),
    },
  });
  await deliver(s, eventOf(purchase, "subscription.updated"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).paidThroughAt).toEqual(before.paidThroughAt);
});

test("a bad signature, an old timestamp or another environment answer 400 and change nothing", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const wrong = await post(s, eventOf(purchase), harness.clock.now(), "whsec_other");
  expect([wrong.status, (wrong.json as { code: string }).code]).toEqual([400, "invalid_webhook_signature"]);
  expect((await post(s, eventOf(purchase), addDays(harness.clock.now(), -1))).status).toBe(400);
  const environment = await post(s, { ...eventOf(purchase), environment: "production" });
  expect(environment.status).toBe(400);
  const unknown = await harness.request(null, "POST", "/v1/providers/ppv_unknown0000/webhook", {});
  expect(unknown.status).toBe(400);
  expect(await eventRows(s)).toEqual([]);
  expect(await licensesOf(s)).toEqual([]);
  expect((await post(s, { ...eventOf(purchase), environment: "sandbox" })).status).toBe(200);
});

test("a body above the limit answers 413 and a deleted source does not verify", async () => {
  const s = await shop();
  const large = await harness.request(null, "POST", `${s.path}/webhook`, { padding: "x".repeat(257 * 1024) });
  expect([large.status, (large.json as { code: string }).code]).toEqual([413, "payload_too_large"]);
  await harness.db
    .update(paymentProviders)
    .set({ status: "deleted", deletedAt: harness.clock.now(), apiKeyEnc: null, webhookSecretEnc: null })
    .where(eq(paymentProviders.id, s.provider.id));
  expect((await post(s, eventOf(subscribed(s)))).status).toBe(400);
});

test("a failed read of the provider answers 500, keeps nothing and the retry of the provider applies", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  const event = eventOf(purchase);
  fake.unavailable = true;
  expect((await post(s, event)).status).toBe(500);
  expect(await eventRows(s)).toEqual([]);
  fake.unavailable = false;
  await deliver(s, event);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("an event the adapter does not apply answers 200 and is stored as ignored", async () => {
  const s = await shop();
  await deliver(s, { id: next("evt"), type: "customer.updated", object: null });
  expect(await eventRows(s)).toMatchObject([{ result: "ignored", objectRef: null }]);
  const purchase = subscribed(s, { isPaid: false });
  await deliver(s, eventOf(purchase));
  expect((await eventRows(s)).map((row) => row.result)).toEqual(["ignored", "ignored"]);
  expect(await ordersOf(s)).toEqual([]);
});

test("a valid token renews the same license and key and moves it to the channel of the provider", async () => {
  const s = await shop();
  const customer = await makeCustomer(s.ctx);
  const license = await makeLicense(s.ctx, { plan: s.plan, customer });
  const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
  const purchase = subscribed(s, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(purchase));
  expect(await ordersOf(s)).toMatchObject([
    { id: orderId, status: "paid", licenseId: license.id, externalPurchaseRef: purchase.purchaseRef, amount: 2_900 },
  ]);
  expect(await licensesOf(s)).toHaveLength(1);
  const [commercial] = await harness.db
    .select()
    .from(licenseCommercial)
    .where(eq(licenseCommercial.licenseId, license.id));
  expect(commercial).toMatchObject({ channel: "provider", providerId: s.provider.id });
  expect((await licenseOf(license.id)).term).toBe("subscription");
  const mails = await mailsOf(harness, s.scope.vendorId);
  expect(mails.filter((mail) => mail.subject.includes("order is ready")).length).toBe(mails.length);
});

test("a late payment of an expired order is accepted without another order and an instance stays on it", async () => {
  const s = await shop();
  const customer = await makeCustomer(s.ctx);
  const orderId = await pendingOrder(s, { customerId: customer.id, status: "expired" });
  const purchase = subscribed(s, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(purchase));
  const [order, ...others] = await ordersOf(s);
  expect(others).toEqual([]);
  expect(order).toMatchObject({ id: orderId, status: "paid", customerId: customer.id });
  expect(order?.terms).toMatchObject({ request: { instance: "jkt_x" } });
});

test("a raw license, a forged token or a token of another source create a new license", async () => {
  const s = await shop();
  const customer = await makeCustomer(s.ctx);
  const license = await makeLicense(s.ctx, { plan: s.plan, customer });
  const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
  const forged = subscribed(s, { token: `${orderId}.forged` });
  await deliver(s, eventOf(forged));
  const raw = subscribed(s, { token: license.id });
  await deliver(s, eventOf(raw));
  const other = await shop();
  const foreign = subscribed(other, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(other, eventOf(foreign));
  expect((await licenseOfPurchase(s, forged.purchaseRef)).id).not.toBe(license.id);
  expect((await licenseOfPurchase(s, raw.purchaseRef)).id).not.toBe(license.id);
  expect((await licenseOfPurchase(other, foreign.purchaseRef)).id).not.toBe(license.id);
  expect(await harness.db.select().from(orders).where(eq(orders.id, orderId))).toMatchObject([{ status: "pending" }]);
});

test("a token over a license with a live subscription ends in mismatch, never in a 500", async () => {
  const s = await shop();
  const first = subscribed(s);
  await deliver(s, eventOf(first));
  const order = await orderOf(s, first.purchaseRef);
  const orderId = await pendingOrder(s, { customerId: order?.customerId ?? "", licenseId: order?.licenseId ?? "" });
  const second = subscribed(s, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(second));
  expect((await eventRows(s)).map((row) => row.result).sort()).toEqual(["applied", "mismatch"]);
  expect(await orderOf(s, second.purchaseRef)).toBeNull();
  expect((await eventsOf(harness, s.scope.vendorId, "provider.event_mismatch"))[0]?.data).toMatchObject({
    reason: "live_subscription",
  });
});

test("a token of a subscription order paid with a perpetual mapping takes the kind paid and its full refund suspends it", async () => {
  const s = await shop({ perpetual: true });
  const customer = await makeCustomer(s.ctx);
  const orderId = await pendingOrder(s, { customerId: customer.id });
  const purchase = oneTime(s, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(purchase));
  const order = await orderOf(s, purchase.purchaseRef);
  expect(order).toMatchObject({ id: orderId, kind: "perpetual", terms: { provider: { mappingId: s.mapping.id } } });
  expect(await licenseOf(order?.licenseId)).toMatchObject({ term: "perpetual", status: "active" });
  fake.change(purchase.purchaseRef, { refundedAmount: 19_900, isFullyRefunded: true });
  await deliver(s, eventOf(purchase, "adjustment.updated"));
  expect(await licenseOf(order?.licenseId)).toMatchObject({ status: "suspended" });
});

test("a token of a perpetual order paid with a subscription mapping takes the kind paid and its renewals move the dates", async () => {
  const s = await shop();
  const customer = await makeCustomer(s.ctx);
  const orderId = await pendingOrder(s, { customerId: customer.id, kind: "perpetual" });
  const purchase = subscribed(s, { token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(purchase));
  const order = await orderOf(s, purchase.purchaseRef);
  expect(order).toMatchObject({ id: orderId, kind: "subscription" });
  const renewedEnd = addDays(harness.clock.now(), 2 * MONTH_DAYS);
  fake.change(purchase.purchaseRef, {
    subscription: { ...(purchase.subscription as NonNullable<FakePurchase["subscription"]>), periodEnd: renewedEnd },
  });
  harness.clock.advance(1000);
  await deliver(s, eventOf(purchase, "subscription.updated"));
  expect((await licenseOf(order?.licenseId)).paidThroughAt).toEqual(renewedEnd);
});

test("a renewal moves the dates once, past due moves nothing and a suspended license stays suspended", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  await deliver(s, eventOf(purchase));
  const before = await licenseOfPurchase(s, purchase.purchaseRef);
  const live = purchase.subscription as NonNullable<FakePurchase["subscription"]>;
  const periodEnd = addDays(live.periodEnd as Date, MONTH_DAYS);
  fake.change(purchase.purchaseRef, { subscription: { ...live, status: "past_due", periodEnd } });
  await deliver(s, eventOf(purchase, "subscription.past_due"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).contractEndsAt).toEqual(before.contractEndsAt);
  fake.change(purchase.purchaseRef, { subscription: { ...live, periodEnd } });
  const renewal = eventOf(purchase, "transaction.completed");
  await deliver(s, renewal);
  await deliver(s, eventOf(purchase, "subscription.updated"));
  const after = await licenseOfPurchase(s, purchase.purchaseRef);
  expect(after).toMatchObject({ paidThroughAt: periodEnd, contractEndsAt: addDays(periodEnd, 3) });
  expect(await eventsOf(harness, s.scope.vendorId, "license.renewed")).toHaveLength(1);
  const paid = (await eventRows(s)).filter((row) => row.amount !== null);
  expect(paid).toHaveLength(2);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, after.id));
  const later = addDays(periodEnd, MONTH_DAYS);
  fake.change(purchase.purchaseRef, { subscription: { ...live, periodEnd: later } });
  await deliver(s, eventOf(purchase, "transaction.completed"));
  expect(await licenseOf(after.id)).toMatchObject({ status: "suspended", paidThroughAt: later });
});

test("a canceled subscription keeps the contract and frees the source of live subscriptions", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  await deliver(s, eventOf(purchase));
  const before = await licenseOfPurchase(s, purchase.purchaseRef);
  const live = purchase.subscription as NonNullable<FakePurchase["subscription"]>;
  fake.change(purchase.purchaseRef, { subscription: { ...live, status: "canceled" } });
  await deliver(s, eventOf(purchase, "subscription.canceled"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).contractEndsAt).toEqual(before.contractEndsAt);
  const [subscription] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(subscription?.status).toBe("canceled");
});

test("a change of quantity or variant updates the terms and below the seats taken it schedules, never revokes", async () => {
  const s = await shop();
  const purchase = subscribed(s, { quantity: 2 });
  await deliver(s, eventOf(purchase));
  const license = await licenseOfPurchase(s, purchase.purchaseRef);
  const other = await makePlan(s.ctx, { maxActivations: 7 });
  await makePlanEntitlement(s.ctx, { plan: other });
  const bigger = next("pri");
  await makeProviderMapping(s.ctx, { provider: s.provider, plan: other, externalRef: bigger, instances: 3 });
  fake.change(purchase.purchaseRef, { externalRef: bigger });
  await deliver(s, eventOf(purchase, "subscription.updated"));
  expect((await licenseOf(license.id)).planId).toBe(other.id);
  await makeActivation(s.ctx, { license });
  await makeActivation(s.ctx, { license });
  await makeActivation(s.ctx, { license });
  const smaller = next("pri");
  await makeProviderMapping(s.ctx, { provider: s.provider, plan: other, externalRef: smaller, instances: 1 });
  fake.change(purchase.purchaseRef, { externalRef: smaller, quantity: 1 });
  await deliver(s, eventOf(purchase, "subscription.updated"));
  expect(await licenseOf(license.id)).toMatchObject({ status: "active", scheduledMaxActivations: 1 });
});

test("a change to a variant without mapping is unmapped and the renewal of the same event still applies", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  await deliver(s, eventOf(purchase));
  const live = purchase.subscription as NonNullable<FakePurchase["subscription"]>;
  const periodEnd = addDays(live.periodEnd as Date, MONTH_DAYS);
  fake.change(purchase.purchaseRef, { externalRef: "pri_unknown", subscription: { ...live, periodEnd } });
  await deliver(s, eventOf(purchase, "subscription.updated"));
  expect((await eventRows(s)).map((row) => row.result).sort()).toEqual(["applied", "unmapped"]);
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).paidThroughAt).toEqual(periodEnd);
});

test("a trial of the provider ends the contract with the trial and the first payment extends it", async () => {
  const s = await shop();
  const trialEnd = addDays(harness.clock.now(), 14);
  const purchase = subscribed(s, {
    amount: 0,
    subscription: {
      id: "sub_trial",
      customerId: "ctm_trial",
      status: "trialing",
      periodEnd: trialEnd,
      cancelAtPeriodEnd: false,
    },
  });
  await deliver(s, eventOf(purchase));
  expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
    contractEndsAt: trialEnd,
    status: "active",
  });
  const periodEnd = addDays(trialEnd, MONTH_DAYS);
  fake.change(purchase.purchaseRef, {
    amount: 2_900,
    subscription: {
      id: "sub_trial",
      customerId: "ctm_trial",
      status: "active",
      periodEnd,
      cancelAtPeriodEnd: false,
    },
  });
  await deliver(s, eventOf(purchase, "transaction.completed"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).contractEndsAt).toEqual(addDays(periodEnd, 3));
  expect((await eventRows(s)).map((row) => row.amount).sort()).toEqual([0, 2_900]);
});

test("the full refund of a perpetual suspends it and a later payment does not resume it", async () => {
  const s = await shop({ perpetual: true });
  const purchase = oneTime(s);
  await deliver(s, eventOf(purchase));
  expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({ term: "perpetual", contractEndsAt: null });
  fake.change(purchase.purchaseRef, { refundedAmount: 19_900, isFullyRefunded: true });
  await deliver(s, eventOf(purchase, "adjustment.updated"));
  expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
    status: "suspended",
    suspensionReason: "refund",
  });
  expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("refunded");
  expect((await noticesOf(s, "payment.refunded"))[0]?.data).toMatchObject({ outcome: "suspended" });
  await deliver(s, eventOf(purchase, "transaction.completed"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).status).toBe("suspended");
  expect(await noticesOf(s, "payment.refunded")).toHaveLength(1);
});

test("a partial refund and the refund of a subscription only record and warn", async () => {
  const s = await shop({ perpetual: true });
  const purchase = oneTime(s);
  await deliver(s, eventOf(purchase));
  fake.change(purchase.purchaseRef, { refundedAmount: 900 });
  await deliver(s, eventOf(purchase, "adjustment.updated"));
  expect((await licenseOfPurchase(s, purchase.purchaseRef)).status).toBe("active");
  expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("paid");
  const monthly = await shop();
  const sub = subscribed(monthly);
  await deliver(monthly, eventOf(sub));
  fake.change(sub.purchaseRef, { refundedAmount: 2_900, isFullyRefunded: true });
  await deliver(monthly, eventOf(sub, "adjustment.updated"));
  expect((await licenseOfPurchase(monthly, sub.purchaseRef)).status).toBe("active");
  expect((await orderOf(monthly, sub.purchaseRef))?.status).toBe("refunded");
  expect((await noticesOf(monthly, "payment.refunded"))[0]?.data).toMatchObject({ outcome: "order_refunded" });
});

test("a dispute suspends the license and cancels the subscription at the end of the period", async () => {
  const s = await shop();
  const purchase = subscribed(s);
  await deliver(s, eventOf(purchase));
  fake.change(purchase.purchaseRef, { isDisputed: true });
  await deliver(s, eventOf(purchase, "dispute.created"));
  expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
    status: "suspended",
    suspensionReason: "dispute",
  });
  expect(fake.canceledSubscriptions).toEqual([purchase.purchaseRef]);
  expect(await noticesOf(s, "payment.disputed")).toHaveLength(1);
});

test("the refund of an extension over a perpetual goes back to the previous terms", async () => {
  const s = await shop({ perpetual: true });
  const first = oneTime(s);
  await deliver(s, eventOf(first));
  const order = await orderOf(s, first.purchaseRef);
  const license = await licenseOf(order?.licenseId);
  const orderId = await pendingOrder(s, {
    customerId: order?.customerId ?? "",
    licenseId: license.id,
    kind: "perpetual",
  });
  const extension = oneTime(s, { quantity: 4, token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(extension));
  expect((await harness.db.select().from(orders).where(eq(orders.id, orderId)))[0]?.licenseId).toBe(license.id);
  const [grown] = await eventsOf(harness, s.scope.vendorId, "license.updated");
  expect(grown?.data).toMatchObject({ channel: "provider" });
  fake.change(extension.purchaseRef, { refundedAmount: 19_900, isFullyRefunded: true });
  await deliver(s, eventOf(extension, "adjustment.updated"));
  expect((await licenseOf(license.id)).status).toBe("active");
  expect((await noticesOf(s, "payment.refunded"))[0]?.data).toMatchObject({ outcome: "reverted" });
});

test("a refund of an extension that cannot go back to the previous plan is mismatch, 200 and Retry reverts it", async () => {
  const s = await shop({ perpetual: true });
  const first = oneTime(s);
  await deliver(s, eventOf(first));
  const order = await orderOf(s, first.purchaseRef);
  const license = await licenseOf(order?.licenseId);
  const orderId = await pendingOrder(s, {
    customerId: order?.customerId ?? "",
    licenseId: license.id,
    kind: "perpetual",
  });
  const extension = oneTime(s, { quantity: 4, token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(extension));
  await harness.db.update(plans).set({ archivedAt: harness.clock.now() }).where(eq(plans.id, s.plan.id));
  fake.change(extension.purchaseRef, { refundedAmount: 19_900, isFullyRefunded: true });
  await deliver(s, eventOf(extension, "adjustment.updated"));
  const refunded = (await eventRows(s)).find((row) => row.result === "mismatch");
  expect(refunded).toBeDefined();
  expect(await noticesOf(s, "provider.event_mismatch")).toMatchObject([{ data: { reason: "plan_archived" } }]);
  expect(await noticesOf(s, "payment.refunded")).toEqual([]);
  expect((await harness.db.select().from(orders).where(eq(orders.id, orderId)))[0]?.status).toBe("paid");
  await harness.db.update(plans).set({ archivedAt: null }).where(eq(plans.id, s.plan.id));
  const answer = await harness.request(s.owner, "POST", `${s.path}/events/${refunded?.id}/retry`);
  expect(answer.status).toBe(200);
  expect((await licenseOf(license.id)).status).toBe("active");
  expect((await noticesOf(s, "payment.refunded"))[0]?.data).toMatchObject({ outcome: "reverted" });
  expect((await harness.db.select().from(orders).where(eq(orders.id, orderId)))[0]?.status).toBe("refunded");
});

test("a refund of an extension over a revoked license records the refund and answers 200", async () => {
  const s = await shop({ perpetual: true });
  const first = oneTime(s);
  await deliver(s, eventOf(first));
  const order = await orderOf(s, first.purchaseRef);
  const license = await licenseOf(order?.licenseId);
  const orderId = await pendingOrder(s, {
    customerId: order?.customerId ?? "",
    licenseId: license.id,
    kind: "perpetual",
  });
  const extension = oneTime(s, { quantity: 4, token: purchaseToken(harness.deps.config, orderId) });
  await deliver(s, eventOf(extension));
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, license.id));
  fake.change(extension.purchaseRef, { refundedAmount: 19_900, isFullyRefunded: true });
  await deliver(s, eventOf(extension, "adjustment.updated"));
  expect((await licenseOf(license.id)).status).toBe("revoked");
  expect((await noticesOf(s, "payment.refunded"))[0]?.data).toMatchObject({ outcome: "order_refunded" });
});

test("a refund of a purchase the provider does not show yet waits and the sweep applies it at birth", async () => {
  const s = await shop({ perpetual: true });
  const purchase = oneTime(s, { refundedAmount: 19_900, isFullyRefunded: true });
  fake.purchases.delete(purchase.purchaseRef);
  await deliver(s, eventOf(purchase, "adjustment.updated"));
  expect(await eventRows(s)).toMatchObject([{ result: "pending_purchase", amount: null }]);
  expect(await ordersOf(s)).toEqual([]);
  fake.put(purchase);
  await sweepProviders(harness.deps);
  const order = await orderOf(s, purchase.purchaseRef);
  expect(order?.status).toBe("refunded");
  expect(await licenseOf(order?.licenseId)).toMatchObject({ status: "suspended", suspensionReason: "refund" });
  expect(await mailsOf(harness, s.scope.vendorId)).toEqual([]);
  expect((await eventRows(s)).map((row) => row.result)).toEqual(["applied", "applied"]);
});

test("a purchase read already disputed is born suspended and a dispute of a subscription cancels it", async () => {
  const s = await shop();
  const purchase = subscribed(s, { isDisputed: true });
  await deliver(s, eventOf(purchase));
  expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
    status: "suspended",
    suspensionReason: "dispute",
  });
  expect(fake.canceledSubscriptions).toEqual([purchase.purchaseRef]);
});

test("a first payment of a subscription refunded with the subscription alive issues and renews", async () => {
  const s = await shop();
  const purchase = subscribed(s, { refundedAmount: 2_900, isFullyRefunded: true });
  await deliver(s, eventOf(purchase));
  const license = await licenseOfPurchase(s, purchase.purchaseRef);
  expect(license.status).toBe("active");
  expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("refunded");
  expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  const live = purchase.subscription as NonNullable<FakePurchase["subscription"]>;
  const periodEnd = addDays(live.periodEnd as Date, MONTH_DAYS);
  fake.change(purchase.purchaseRef, { subscription: { ...live, periodEnd } });
  await deliver(s, eventOf(purchase, "transaction.completed"));
  expect(await licenseOf(license.id)).toMatchObject({
    status: "active",
    paidThroughAt: periodEnd,
    contractEndsAt: addDays(periodEnd, 3),
  });
});

test("a purchase without mapping stays unmapped, warns daily and Retry applies it after mapping", async () => {
  const s = await shop();
  const purchase = subscribed(s, { externalRef: "pri_later" });
  await deliver(s, eventOf(purchase, "transaction.completed"));
  await deliver(s, eventOf(purchase, "subscription.created"));
  const waiting = await eventRows(s);
  expect(waiting.map((row) => row.result)).toEqual(["unmapped", "unmapped"]);
  expect(await ordersOf(s)).toEqual([]);
  await sweepProviders(harness.deps);
  await sweepProviders(harness.deps);
  expect(await noticesOf(s, "provider.events_unmapped")).toMatchObject([{ data: { count: 2 } }]);
  expect(await eventRows(s)).toHaveLength(2);
  const failed = await harness.request(s.owner, "POST", `${s.path}/events/${waiting[0]?.id}/retry`);
  expect((failed.json as { result: string }).result).toBe("unmapped");
  await makeProviderMapping(s.ctx, { provider: s.provider, plan: s.plan, externalRef: "pri_later", interval: "P1M" });
  const retried = await harness.request(s.owner, "POST", `${s.path}/events/${waiting[0]?.id}/retry`);
  expect([retried.status, (retried.json as { result: string }).result]).toEqual([200, "applied"]);
  expect(await licensesOf(s)).toHaveLength(1);
  expect((await eventRows(s)).map((row) => row.result)).toEqual(["applied", "applied"]);
  const again = await harness.request(s.owner, "POST", `${s.path}/events/${waiting[0]?.id}/retry`);
  expect([again.status, (again.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("a disabled mapping is mismatch with its event and notice, and Retry after fixing it applies once", async () => {
  const s = await shop();
  await harness.db
    .update(providerMappings)
    .set({ enabled: false })
    .where(eq(providerMappings.id, s.mapping.id as string));
  const purchase = subscribed(s);
  const answer = await post(s, eventOf(purchase));
  expect(answer.status).toBe(200);
  const [row] = await eventRows(s);
  expect(row).toMatchObject({ result: "mismatch", amount: null });
  expect(await ordersOf(s)).toEqual([]);
  expect(await harness.db.select().from(customers).where(eq(customers.vendorId, s.scope.vendorId))).toEqual([]);
  expect(await eventsOf(harness, s.scope.vendorId, "provider.event_mismatch")).toHaveLength(1);
  expect(await noticesOf(s, "provider.event_mismatch")).toMatchObject([{ data: { reason: "mapping_disabled" } }]);
  await harness.db
    .update(providerMappings)
    .set({ enabled: true })
    .where(eq(providerMappings.id, s.mapping.id as string));
  const path = `${s.path}/events/${row?.id}/retry`;
  const answers = await Promise.all([harness.request(s.owner, "POST", path), harness.request(s.owner, "POST", path)]);
  expect(answers.map((item) => item.status).sort()).toEqual([200, 200]);
  expect(await licensesOf(s)).toHaveLength(1);
  expect(await eventRows(s)).toMatchObject([{ result: "applied", amount: 2_900 }]);
});

test("an archived plan is mismatch and rolls back the customer, the order and the license", async () => {
  const s = await shop();
  await harness.db.update(plans).set({ archivedAt: harness.clock.now() }).where(eq(plans.id, s.plan.id));
  await deliver(s, eventOf(subscribed(s)));
  expect(await eventRows(s)).toMatchObject([{ result: "mismatch" }]);
  expect(await ordersOf(s)).toEqual([]);
  expect(await harness.db.select().from(customers).where(eq(customers.vendorId, s.scope.vendorId))).toEqual([]);
  expect((await eventsOf(harness, s.scope.vendorId, "provider.event_mismatch"))[0]?.data).toMatchObject({
    reason: "plan_archived",
  });
});

test("a retry of an event of another vendor is not found and an event of the source can be retried only by its team", async () => {
  const s = await shop();
  const other = await shop();
  await harness.db
    .update(providerMappings)
    .set({ enabled: false })
    .where(eq(providerMappings.id, s.mapping.id as string));
  await deliver(s, eventOf(subscribed(s)));
  const [row] = await eventRows(s);
  const foreign = await harness.request(other.owner, "POST", `${other.path}/events/${row?.id}/retry`);
  expect(foreign.status).toBe(404);
  const limited = {
    ...s.owner,
    credential: "api_key" as const,
    scopes: ["products:write"],
    productIds: [s.scope.productId],
  };
  const narrow = await harness.request(limited, "POST", `${s.path}/events/${row?.id}/retry`);
  expect(narrow.status).toBe(403);
});

test("the history of a source is for credentials without a product limit: a key of another product never reads its amounts", async () => {
  const s = await shop();
  await deliver(s, eventOf(subscribed(s)));
  const reader = { ...s.owner, credential: "api_key" as const, scopes: ["products:read"] };
  const whole = await harness.request(reader, "GET", `${s.path}/events`);
  expect(whole.status).toBe(200);
  expect((whole.json as { data: { amount: number | null }[] }).data).toMatchObject([{ amount: 2_900 }]);
  for (const productIds of [["prod_another"], [s.scope.productId]]) {
    const limited = await harness.request({ ...reader, productIds }, "GET", `${s.path}/events`);
    expect(limited.status).toBe(403);
    expect(limited.text).not.toContain("2900");
  }
});

test("without the license a payment on an existing mapping issues, Sync now and Retry work and creating a source is 403", async () => {
  const s = await shop();
  const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
    ...harness.apiDeps,
    marquekeyPublicKeys: ["unused"],
  });
  const purchase = subscribed(s);
  const signed = fake.signed(SECRET, eventOf(purchase), harness.clock.now());
  const paid = await locked.request(null, "POST", `${s.path}/webhook`, JSON.parse(signed.body), {
    headers: signed.headers,
  });
  expect(paid.status).toBe(200);
  expect(await licensesOf(s)).toHaveLength(1);
  const lost = subscribed(s);
  const synced = await locked.request(s.owner, "POST", `${s.path}/sync`);
  expect(synced.status).toBe(200);
  expect(await orderOf(s, lost.purchaseRef)).not.toBeNull();
  const unmapped = subscribed(s, { externalRef: "pri_no" });
  await deliver(s, eventOf(unmapped));
  const row = (await eventRows(s)).find((item) => item.result === "unmapped");
  const retried = await locked.request(s.owner, "POST", `${s.path}/events/${row?.id}/retry`);
  expect(retried.status).toBe(200);
  const created = await locked.request(s.owner, "POST", "/v1/providers", { kind: "paddle", apiKey: "x" });
  expect([created.status, (created.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
});
