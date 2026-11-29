import { beforeEach, expect, test } from "bun:test";
import { contacts } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { paymentProviders, providerEvents, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { makeProviderMapping } from "@marquekey/db/testing/providers.factory";
import { addDays, addHours } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { mailsOf } from "../../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { httpProviders } from "../../infra/providers.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { eventsOf, fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { useHarness } from "../../infra/testing.ts";
import { purchaseToken } from "../../provider-purchases/provider-purchases.service.ts";
import { withRoot } from "../../trust/testing/trust.fixtures.ts";
import { providerBillingUrl } from "../providers.portal.ts";
import { sweepProviders } from "../providers.sync.ts";
import { PaddleApiFake, type PaddlePurchaseHandle } from "./testing/paddle.api.fake.ts";
import { type PaddleEvent, signedPaddle } from "./testing/paddle.fixtures.ts";

const harness = useHarness("paddle_webhook");
const MONTH = { interval: "month", frequency: 1 } as const;
const TAXED_MONTH = 3_190;
let api: PaddleApiFake;
let serial = 0;

beforeEach(() => {
  api = new PaddleApiFake();
  harness.deps.providers = httpProviders(api.outbound);
});

const email = () => {
  serial += 1;
  return `buyer${serial}@example.com`;
};

async function shop(options: { perpetual?: boolean; trialDays?: number } = {}) {
  const setup = await withRoot(harness, "test");
  const { owner, scope } = setup;
  const ctx = fixtureContextOf(harness, "paddle_webhook", { ...scope });
  const connected = await harness.request(owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: api.key("sandbox"),
  });
  expect(connected.status).toBe(201);
  const providerId = (connected.json as { id: string }).id;
  const [provider] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, providerId));
  const setting = [...(api.tables["notification-settings"]?.values() ?? [])].at(-1);
  if (!provider || !setting) {
    throw new Error("no provider");
  }
  const plan = await makePlan(ctx, { maxActivations: 5 });
  await makePlanEntitlement(ctx, { plan });
  const now = harness.clock.now();
  const price = options.perpetual
    ? api.price({ name: "Lifetime", amount: 19_900, cycle: null }, now)
    : api.price(
        {
          name: "Monthly",
          amount: 2_900,
          cycle: MONTH,
          ...(options.trialDays ? { trial: { interval: "day", frequency: options.trialDays } as const } : {}),
        },
        now,
      );
  const mapping = await makeProviderMapping(ctx, {
    provider,
    plan,
    externalRef: price.id as string,
    interval: options.perpetual ? null : "P1M",
    perpetual: options.perpetual ?? false,
    instances: 2,
  });
  return {
    ...setup,
    ctx,
    provider,
    plan,
    price,
    mapping,
    secret: setting.endpoint_secret_key as string,
    path: `/v1/providers/${providerId}`,
  };
}

type Shop = Awaited<ReturnType<typeof shop>>;

function buy(s: Shop, options: { customData?: Record<string, unknown>; quantity?: number; trial?: boolean } = {}) {
  return api.checkout({ price: s.price, email: email(), name: "Ada Buyer", at: harness.clock.now(), ...options });
}

function post(s: Shop, event: PaddleEvent, at = harness.clock.now(), secret = s.secret) {
  const signed = signedPaddle(secret, event, at);
  return harness.request(null, "POST", `${s.path}/webhook`, undefined, {
    headers: { "paddle-signature": signed.signature },
    raw: new TextEncoder().encode(signed.body),
  });
}

async function deliver(s: Shop, ...events: PaddleEvent[]) {
  for (const event of events) {
    const answer = await post(s, event);
    expect([answer.status, answer.json]).toEqual([200, { received: true }]);
  }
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

const licenseOfPurchase = async (s: Shop, purchase: PaddlePurchaseHandle) =>
  licenseOf((await orderOf(s, purchase.purchaseRef))?.licenseId);
const licensesOf = (s: Shop) => harness.db.select().from(licenses).where(eq(licenses.vendorId, s.scope.vendorId));
const ordersOf = (s: Shop) => harness.db.select().from(orders).where(eq(orders.providerId, s.provider.id));
const eventRows = (s: Shop) =>
  harness.db.select().from(providerEvents).where(eq(providerEvents.providerId, s.provider.id));
const applied = (purchase: PaddlePurchaseHandle) =>
  purchase.events.filter((event) => !["customer.created", "transaction.paid"].includes(event.event_type));

async function pendingOrder(s: Shop, values: { customerId: string; licenseId?: string }) {
  const at = harness.clock.now();
  serial += 1;
  const id = `ord_01J${String(serial).padStart(23, "0")}`;
  await harness.db.insert(orders).values({
    id,
    vendorId: s.scope.vendorId,
    productId: s.scope.productId,
    mode: s.scope.mode,
    kind: "subscription",
    customerId: values.customerId,
    licenseId: values.licenseId ?? null,
    providerId: s.provider.id,
    terms: { request: { instance: "jkt_x" }, checkout: { expiresAt: at.toISOString() } },
    amount: 0,
    currency: "usd",
    status: "pending",
    createdAt: at,
    updatedAt: at,
  });
  return id;
}

test("connecting a sandbox account reads it, registers the webhook and keeps both secrets out of every answer", async () => {
  const s = await shop();
  const [setting] = [...(api.tables["notification-settings"]?.values() ?? [])];
  expect(setting).toMatchObject({
    destination: `${harness.deps.config.MARQUEKEY_PUBLIC_URL.replace(/\/+$/, "")}${s.path}/webhook`,
    type: "url",
    api_version: 1,
    traffic_source: "platform",
  });
  expect(s.provider).toMatchObject({
    kind: "paddle",
    accountLabel: "Acme Paddle",
    environment: "sandbox",
    webhookEndpointId: setting?.id,
  });
  const read = await harness.request(s.owner, "GET", s.path);
  const listed = await harness.request(s.owner, "GET", "/v1/providers");
  const serialized = JSON.stringify([read.json, listed.json]);
  expect(serialized).not.toContain("pdl_sdbx_apikey_");
  expect(serialized).not.toContain(s.secret);
  expect(serialized).not.toContain("pdl_ntfset_");
  const removed = await harness.request(s.owner, "DELETE", s.path);
  expect(removed.status).toBe(200);
  expect(api.tables["notification-settings"]?.size).toBe(0);
});

test("a live key in test mode, a key Paddle rejects or one without the reads answer and save nothing", async () => {
  const { owner } = await withRoot(harness, "test");
  const live = await harness.request(owner, "POST", "/v1/providers", { kind: "paddle", apiKey: api.key("production") });
  expect([live.status, (live.json as { code: string }).code]).toEqual([422, "provider_mode_mismatch"]);
  const unknown = await harness.request(owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: "pdl_sdbx_apikey_01kdxunknown0000000000000000_unknownunknownunknownu_AQO",
  });
  expect((unknown.json as { code: string }).code).toBe("provider_credentials_invalid");
  const limited = await harness.request(owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: api.key("sandbox", { permissions: ["transaction.read"] }),
  });
  expect((limited.json as { code: string }).code).toBe("provider_credentials_invalid");
  expect(await harness.db.select().from(paymentProviders).where(eq(paymentProviders.vendorId, owner.vendorId))).toEqual(
    [],
  );
  expect(api.tables["notification-settings"]?.size).toBe(0);
});

test("the events of a first purchase create the customer, the order, the license and the key email once", async () => {
  const s = await shop();
  const purchase = buy(s, { quantity: 2 });
  await deliver(s, ...purchase.events);
  const order = await orderOf(s, purchase.purchaseRef);
  expect(order).toMatchObject({ status: "paid", kind: "subscription", amount: TAXED_MONTH * 2, currency: "usd" });
  const license = await licenseOf(order?.licenseId);
  expect(license).toMatchObject({
    status: "active",
    term: "subscription",
    planId: s.plan.id,
    paidThroughAt: purchase.periodEnd(),
    contractEndsAt: addDays(purchase.periodEnd(), 3),
  });
  const [contact] = await harness.db
    .select()
    .from(contacts)
    .where(eq(contacts.customerId, order?.customerId ?? ""));
  expect(contact).toMatchObject({ email: purchase.events[0]?.data.email, name: "Ada Buyer" });
  const [subscription] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(subscription).toMatchObject({
    licenseId: license.id,
    externalSubscriptionId: purchase.subscriptionId,
    externalCustomerId: purchase.subscription.customer_id,
    status: "active",
  });
  const rows = await eventRows(s);
  expect(rows.map((row) => [row.type, row.result, row.purchaseRef])).toEqual([
    ["customer.created", "ignored", null],
    ["transaction.paid", "ignored", null],
    ["subscription.created", "applied", purchase.purchaseRef],
    ["transaction.completed", "applied", purchase.purchaseRef],
  ]);
  expect(rows.filter((row) => row.amount !== null)).toMatchObject([{ amount: TAXED_MONTH * 2, currency: "usd" }]);
  expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  const url = await providerBillingUrl(harness.deps, license);
  expect(url).toContain(`action=view_subscription&subscription_id=${purchase.subscriptionId}`);
});

test("the events of one purchase in parallel and in reverse order create one order, one license and one email", async () => {
  const s = await shop();
  const purchase = buy(s);
  const updated = purchase.changeSubscription({}, "subscription.updated", harness.clock.now());
  const events = [...applied(purchase), updated].reverse();
  const answers = await Promise.all(events.map((event) => post(s, event)));
  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
  await Promise.all(events.map((event) => post(s, event)));
  expect(await ordersOf(s)).toHaveLength(1);
  expect(await licensesOf(s)).toHaveLength(1);
  expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  const rows = await eventRows(s);
  expect(rows.map((row) => row.result)).toEqual(["applied", "applied", "applied"]);
  expect(new Set(rows.map((row) => row.purchaseRef))).toEqual(new Set([purchase.purchaseRef]));
});

test("a valid mk token renews the same license, a raw target, a forged token or another source never touch it", async () => {
  const s = await shop();
  const customer = await makeCustomer(s.ctx);
  const license = await makeLicense(s.ctx, { plan: s.plan, customer });
  const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
  const raw = buy(s, { customData: { targetLicenseId: license.id, instance: "jkt_raw", orderId } });
  const forged = buy(s, { customData: { mk: `${orderId}.forged` } });
  await deliver(s, ...applied(raw), ...applied(forged));
  const other = await shop();
  const foreign = api.checkout({
    price: other.price,
    email: email(),
    at: harness.clock.now(),
    customData: { mk: purchaseToken(harness.deps.config, orderId) },
  });
  await deliver(other, ...applied(foreign));
  for (const [where, purchase] of [
    [s, raw],
    [s, forged],
    [other, foreign],
  ] as const) {
    expect((await licenseOfPurchase(where, purchase)).id).not.toBe(license.id);
  }
  expect(await harness.db.select().from(orders).where(eq(orders.id, orderId))).toMatchObject([{ status: "pending" }]);
  const valid = buy(s, { customData: { mk: purchaseToken(harness.deps.config, orderId) } });
  await deliver(s, ...applied(valid));
  expect(await harness.db.select().from(orders).where(eq(orders.id, orderId))).toMatchObject([
    { status: "paid", licenseId: license.id, externalPurchaseRef: valid.purchaseRef },
  ]);
  expect(await licenseOf(license.id)).toMatchObject({ term: "subscription", paidThroughAt: valid.periodEnd() });
});

test("an mk token of a subscription checkout paid with a one-time price takes the kind paid and its refund suspends it", async () => {
  const s = await shop({ perpetual: true });
  const customer = await makeCustomer(s.ctx);
  const orderId = await pendingOrder(s, { customerId: customer.id });
  const purchase = buy(s, { customData: { mk: purchaseToken(harness.deps.config, orderId) } });
  await deliver(s, ...applied(purchase));
  const [order] = await harness.db.select().from(orders).where(eq(orders.id, orderId));
  expect(order).toMatchObject({ status: "paid", kind: "perpetual", externalPurchaseRef: purchase.purchaseRef });
  const refund = purchase.adjust("refund", null, harness.clock.now());
  await deliver(s, refund.event, purchase.approve(refund.adjustment, harness.clock.now()));
  expect(await licenseOf(order?.licenseId)).toMatchObject({ term: "perpetual", status: "suspended" });
});

test("a lost webhook is issued once by the sweep, which reads the events of Paddle since the window", async () => {
  const s = await shop();
  const purchase = buy(s);
  harness.clock.advance(60_000);
  await sweepProviders(harness.deps);
  await sweepProviders(harness.deps);
  expect(await licensesOf(s)).toHaveLength(1);
  expect((await licenseOfPurchase(s, purchase)).paidThroughAt).toEqual(purchase.periodEnd());
  const listed = api.requests.filter((request) => request.url.pathname === "/events");
  expect(listed[0]?.url.searchParams.get("from")).toBe(addHours(harness.clock.now(), -72).toISOString());
  await deliver(s, ...applied(purchase));
  expect(await licensesOf(s)).toHaveLength(1);
});

test("a refund approved before Paddle shows the purchase waits, and the perpetual is born suspended", async () => {
  const s = await shop({ perpetual: true });
  const purchase = buy(s);
  api.hidden.add(purchase.transactionId);
  const refund = purchase.adjust("refund", null, harness.clock.now());
  await deliver(s, purchase.approve(refund.adjustment, harness.clock.now()));
  expect((await eventRows(s)).map((row) => row.result)).toEqual(["pending_purchase"]);
  expect(await ordersOf(s)).toEqual([]);
  api.hidden.delete(purchase.transactionId);
  await sweepProviders(harness.deps);
  const license = await licenseOfPurchase(s, purchase);
  expect(license).toMatchObject({ term: "perpetual", status: "suspended" });
  expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("refunded");
  expect(await mailsOf(harness, s.scope.vendorId)).toEqual([]);
});

test("a refund of a subscription before the purchase is seen issues the license and only records the refund", async () => {
  const s = await shop();
  const purchase = buy(s);
  api.hidden.add(purchase.purchaseRef);
  const refund = purchase.adjust("refund", 1_000, harness.clock.now());
  await deliver(s, refund.event, purchase.approve(refund.adjustment, harness.clock.now()));
  api.hidden.delete(purchase.purchaseRef);
  await sweepProviders(harness.deps);
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ status: "active" });
  expect(await eventsOf(harness, s.scope.vendorId, "payment.refunded")).toMatchObject([
    { data: { amountRefunded: 1_000, isFull: false } },
  ]);
});

test("a pending refund changes nothing, its approval suspends the perpetual and a later payment does not resume it", async () => {
  const s = await shop({ perpetual: true });
  const purchase = buy(s);
  await deliver(s, ...applied(purchase));
  const refund = purchase.adjust("refund", null, harness.clock.now());
  await deliver(s, refund.event);
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ status: "active" });
  expect(await eventsOf(harness, s.scope.vendorId, "payment.refunded")).toEqual([]);
  await deliver(s, purchase.approve(refund.adjustment, harness.clock.now()));
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ status: "suspended" });
  await deliver(s, api.emit("transaction.completed", purchase.transaction, harness.clock.now()));
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ status: "suspended" });
});

test("a chargeback suspends the license and cancels the subscription at the end of the period", async () => {
  const s = await shop();
  const purchase = buy(s);
  await deliver(s, ...applied(purchase));
  await deliver(s, purchase.adjust("chargeback", null, harness.clock.now()).event);
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ status: "suspended" });
  expect(api.canceled).toEqual([
    { id: purchase.subscriptionId as string, body: { effective_from: "next_billing_period" } },
  ]);
  expect(await eventsOf(harness, s.scope.vendorId, "payment.disputed")).toHaveLength(1);
});

test("a renewal moves the dates once with its amount, and a cancellation keeps the contract", async () => {
  const s = await shop();
  const purchase = buy(s);
  await deliver(s, ...applied(purchase));
  const firstEnd = purchase.periodEnd();
  harness.clock.set(addDays(firstEnd, -1));
  const renewal = purchase.renew(firstEnd);
  await deliver(s, ...renewal, ...renewal);
  const license = await licenseOfPurchase(s, purchase);
  expect(license).toMatchObject({
    paidThroughAt: purchase.periodEnd(),
    contractEndsAt: addDays(purchase.periodEnd(), 3),
  });
  expect(await eventsOf(harness, s.scope.vendorId, "license.renewed")).toHaveLength(1);
  expect((await eventRows(s)).filter((row) => row.amount !== null)).toHaveLength(2);
  const contract = license.contractEndsAt;
  await deliver(
    s,
    purchase.changeSubscription(
      { scheduledChange: { action: "cancel", effectiveAt: purchase.periodEnd() } },
      "subscription.updated",
      harness.clock.now(),
    ),
  );
  const [scheduled] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(scheduled?.cancelAtPeriodEnd).toBe(true);
  await deliver(
    s,
    purchase.changeSubscription(
      { status: "canceled", period: null, scheduledChange: null, canceledAt: harness.clock.now() },
      "subscription.canceled",
      harness.clock.now(),
    ),
  );
  expect((await licenseOfPurchase(s, purchase)).contractEndsAt).toEqual(contract);
  const [canceled] = await harness.db
    .select()
    .from(providerSubscriptions)
    .where(eq(providerSubscriptions.providerId, s.provider.id));
  expect(canceled?.status).toBe("canceled");
});

test("a trial of Paddle ends the contract with the trial and the first payment extends it", async () => {
  const s = await shop({ trialDays: 14 });
  const purchase = buy(s, { trial: true });
  await deliver(s, ...applied(purchase));
  const trialEnd = addDays(harness.clock.now(), 14);
  expect(await licenseOfPurchase(s, purchase)).toMatchObject({ paidThroughAt: trialEnd, contractEndsAt: trialEnd });
  harness.clock.set(addDays(trialEnd, -1));
  await deliver(s, ...purchase.renew(trialEnd));
  expect((await licenseOfPurchase(s, purchase)).paidThroughAt).toEqual(purchase.periodEnd());
});

test("a bad signature, a stale timestamp or another secret answer 400 and change nothing", async () => {
  const s = await shop();
  const purchase = buy(s);
  const [event] = applied(purchase);
  if (!event) {
    throw new Error("no event");
  }
  const wrong = await post(s, event, harness.clock.now(), "pdl_ntfset_other");
  expect([wrong.status, (wrong.json as { code: string }).code]).toEqual([400, "invalid_webhook_signature"]);
  expect((await post(s, event, new Date(harness.clock.now().getTime() - 301_000))).status).toBe(400);
  const signed = signedPaddle(s.secret, event, harness.clock.now());
  const changed = signed.body.replace('"quantity": 1', '"quantity": 9');
  expect(changed).not.toBe(signed.body);
  const tampered = await harness.request(null, "POST", `${s.path}/webhook`, undefined, {
    headers: { "paddle-signature": signed.signature },
    raw: new TextEncoder().encode(changed),
  });
  expect(tampered.status).toBe(400);
  expect(await eventRows(s)).toEqual([]);
  expect(await licensesOf(s)).toEqual([]);
});

test("a disabled mapping is mismatch and Retry after enabling it applies once", async () => {
  const s = await shop();
  await harness.db.update(providerMappings).set({ enabled: false }).where(eq(providerMappings.id, s.mapping.id));
  const purchase = buy(s);
  await deliver(s, ...applied(purchase));
  const rows = await eventRows(s);
  expect(rows.map((row) => row.result)).toEqual(["mismatch", "mismatch"]);
  expect(await eventsOf(harness, s.scope.vendorId, "provider.event_mismatch")).not.toEqual([]);
  await harness.db.update(providerMappings).set({ enabled: true }).where(eq(providerMappings.id, s.mapping.id));
  const retried = await harness.request(s.owner, "POST", `${s.path}/events/${rows[0]?.id}/retry`);
  expect(retried.status).toBe(200);
  expect((await eventRows(s)).map((row) => row.result)).toEqual(["applied", "applied"]);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("without the license a Paddle payment on an existing mapping issues and Sync now works", async () => {
  const s = await shop();
  const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
    ...harness.apiDeps,
    marquekeyPublicKeys: ["unused"],
  });
  const purchase = buy(s);
  const [event] = applied(purchase);
  const signed = signedPaddle(s.secret, event as PaddleEvent, harness.clock.now());
  const paid = await locked.request(null, "POST", `${s.path}/webhook`, undefined, {
    headers: { "paddle-signature": signed.signature },
    raw: new TextEncoder().encode(signed.body),
  });
  expect(paid.status).toBe(200);
  const lost = buy(s);
  expect((await locked.request(s.owner, "POST", `${s.path}/sync`)).status).toBe(200);
  expect(await orderOf(s, lost.purchaseRef)).not.toBeNull();
  expect(await licensesOf(s)).toHaveLength(2);
  const created = await locked.request(s.owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: api.key("sandbox"),
  });
  expect([created.status, (created.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
});
