import { beforeEach, expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { paymentLinks } from "@marquekey/db/payment-links";
import { storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { NOTICES } from "@marquekey/platform/notices";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { translate } from "../infra/i18n.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { expireSwitchedOffSessions } from "../orders/orders.sessions.ts";
import { retryDuplicateRefunds } from "../stripe-events/stripe-events.links.ts";
import {
  type Buyer,
  deliver,
  newBuyer,
  openShop,
  orderRow,
  type Shop,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";
import { expirePaymentLinks } from "./payment-links.service.ts";

const harness = useHarness("payment_links");
const random = seededRandom("payment-links");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const world = () => new StripeWorld(stripe, `pl${worlds++}x`);

interface Created {
  paymentLink: { id: string; status: string; quote: Record<string, unknown>; expiresAt: string };
  url: string;
}

async function linkShop(settings: Partial<typeof storeSettings.$inferInsert> = {}) {
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ paymentLinksEnabled: true, ...settings })
    .where(and(eq(storeSettings.vendorId, s.vendorId), eq(storeSettings.productId, s.productId)));
  return s;
}

const sales = (s: Shop): TestPrincipal => ({ ...s.owner, role: "sales" });

async function createLink(s: Shop, who: Buyer, body: Record<string, unknown> = {}) {
  const response = await harness.request(sales(s), "POST", "/v1/payment-links", {
    customerId: who.customerId,
    contactEmail: who.email,
    planId: s.planId,
    term: "fixed",
    interval: "P1Y",
    amount: 120_000,
    ...body,
  });
  expect(response.status).toBe(201);
  return response.json as Created;
}

function tokenOf(created: Created): string {
  const token = /\/pay\/(mk_pay_[A-Za-z0-9_-]+)$/.exec(created.url)?.[1];
  if (!token) {
    throw new Error(`no token in ${created.url}`);
  }
  return token;
}

function store(s: Shop, method: string, path: string, cookie?: string) {
  const origin = `http://${s.host}`;
  return harness.request(null, method, `${origin}${path}`, undefined, {
    headers: { origin, "x-store-mode": "test", ...(cookie === undefined ? {} : { cookie }) },
  });
}

async function open(s: Shop, token: string, who: Buyer) {
  const response = await store(s, "POST", `/v1/store/pay/${token}`, who.cookie);
  expect(response.status).toBe(200);
  return response.json as { status: "checkout" | "paid"; url?: string };
}

async function linkRow(id: string) {
  const [row] = await harness.db.select().from(paymentLinks).where(eq(paymentLinks.id, id));
  if (!row) {
    throw new Error(`no link ${id}`);
  }
  return row;
}

async function currentOrder(id: string) {
  return orderRow(harness, (await linkRow(id)).orderId ?? "");
}

async function completed(s: Shop, w: StripeWorld, sessionId: string) {
  const response = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: sessionId,
  });
  expect(response.status).toBe(200);
}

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

async function lastEmailText(vendorId: string) {
  const rows = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  const row = rows.at(-1);
  if (!row) {
    throw new Error("no email");
  }
  const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
  return JSON.parse(payload).text as string;
}

test("sales creates a quote whose URL is shown once and emailed; reads never show the token", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { description: "Annual deal" });
  const token = tokenOf(created);
  expect(created.url).toBe(`http://${s.host}/test/pay/${token}`);
  expect(created.paymentLink).toMatchObject({
    status: "open",
    quote: { term: "fixed", interval: "P1Y", amount: 120_000, currency: "usd", description: "Annual deal" },
    expiresAt: addDays(harness.clock.now(), 30).toISOString(),
  });
  expect(await lastEmailText(s.vendorId)).toContain(created.url);
  const row = await linkRow(created.paymentLink.id);
  expect(row.tokenHash).not.toContain(token);
  const listed = await harness.request(sales(s), "GET", `/v1/payment-links?productId=${s.productId}`);
  const one = await harness.request(sales(s), "GET", `/v1/payment-links/${created.paymentLink.id}`);
  for (const read of [listed, one]) {
    expect(read.status).toBe(200);
    expect(read.text).not.toContain(token);
  }
  expect((listed.json as { data: unknown[] }).data).toHaveLength(1);
  const logged = harness.requestLogs.filter((entry) => entry.operationId === "paymentLinks.create");
  expect(logged.length).toBeGreaterThan(0);
  expect(JSON.stringify(logged)).not.toContain(token);
  expect((await eventsOf(harness, s.vendorId, "payment_link.created")).map((event) => event.data)).toMatchObject([
    { paymentLinkId: created.paymentLink.id, amount: 120_000 },
  ]);
  expect(JSON.stringify(await eventsOf(harness, s.vendorId, "payment_link.created"))).not.toContain(token);
});

test("support cannot manage links and a product with links off refuses new ones", async () => {
  const s = await linkShop({ paymentLinksEnabled: false });
  const who = await newBuyer(harness, s, random);
  const body = { customerId: who.customerId, planId: s.planId, term: "perpetual", amount: 5000 };
  const support = await harness.request({ ...s.owner, role: "support" }, "POST", "/v1/payment-links", body);
  expect(support.status).toBe(403);
  const off = await harness.request(sales(s), "POST", "/v1/payment-links", body);
  expect([off.status, (off.json as { code: string }).code]).toEqual([409, "payment_links_disabled"]);
  const noPeriod = await harness.request(sales(s), "POST", "/v1/payment-links", { ...body, term: "subscription" });
  expect(noPeriod.status).toBe(422);
});

test("the page shows the quote with the masked recipient; a different contact cannot pay", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const other = await newBuyer(harness, s, random);
  const token = tokenOf(await createLink(s, who));
  const anonymous = await store(s, "GET", `/v1/store/pay/${token}`);
  expect(anonymous.status).toBe(200);
  expect(anonymous.json).toMatchObject({
    status: "open",
    isSignedIn: false,
    isRecipient: null,
    recipient: `${who.email.slice(0, 1)}***@example.test`,
    quote: { term: "fixed", amount: 120_000, isRenewal: false },
  });
  expect((await store(s, "GET", `/v1/store/pay/${token}`, other.cookie)).json).toMatchObject({ isRecipient: false });
  const refused = await store(s, "POST", `/v1/store/pay/${token}`, other.cookie);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([403, "forbidden"]);
  const unsigned = await store(s, "POST", `/v1/store/pay/${token}`);
  expect([unsigned.status, (unsigned.json as { code: string }).code]).toEqual([401, "invalid_token"]);
  const unknown = await store(s, "GET", `/v1/store/pay/mk_pay_${"x".repeat(43)}`);
  expect([unknown.status, (unknown.json as { code: string }).code]).toEqual([401, "invalid_token"]);
  expect(stripe.checkoutSessions).toHaveLength(0);
});

test("paying a fixed term issues a sales license with the negotiated price and marks the link paid", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { maxActivations: 3, featuresAdd: ["audit"] });
  const opened = await open(s, tokenOf(created), who);
  expect(opened.status).toBe("checkout");
  const params = stripe.checkoutSessions.at(-1)?.params as Record<string, unknown>;
  expect(params).toMatchObject({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { unit_amount: 120_000, currency: "usd" } }],
  });
  const order = await currentOrder(created.paymentLink.id);
  const w = world();
  const paid = await w.payOnce(harness, order);
  await completed(s, w, paid.sessionId);
  const after = await orderRow(harness, order.id);
  expect(after.status).toBe("paid");
  const license = await licenseOf(after.licenseId);
  expect(license).toMatchObject({ term: "fixed", status: "active", customerId: who.customerId });
  expect(license.contractEndsAt?.toISOString()).toBe(new Date("2027-01-01T00:00:00.000Z").toISOString());
  const [commercial] = await harness.db
    .select()
    .from(licenseCommercial)
    .where(eq(licenseCommercial.licenseId, license.id));
  expect(commercial).toMatchObject({ channel: "sales", priceAmount: 120_000, interval: "P1Y" });
  expect(await linkRow(created.paymentLink.id)).toMatchObject({ status: "paid", orderId: order.id });
  expect((await eventsOf(harness, s.vendorId, "payment_link.paid")).map((event) => event.data)).toMatchObject([
    { paymentLinkId: created.paymentLink.id, orderId: order.id },
  ]);
  expect(await open(s, tokenOf(created), who)).toEqual({ status: "paid" });
  expect((await store(s, "GET", `/v1/store/pay/${tokenOf(created)}`)).json).toMatchObject({ status: "paid" });
});

test("opening again expires the previous session and its order; a session already paid shows Already paid", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who);
  const token = tokenOf(created);
  await open(s, token, who);
  const first = await currentOrder(created.paymentLink.id);
  await open(s, token, who);
  const second = await currentOrder(created.paymentLink.id);
  expect(second.id).not.toBe(first.id);
  expect(stripe.expiredSessions.map((entry) => entry.id)).toEqual([first.stripeCheckoutSessionId ?? ""]);
  expect((await orderRow(harness, first.id)).status).toBe("expired");
  const w = world();
  await w.payOnce(harness, second);
  expect(await open(s, token, who)).toEqual({ status: "paid" });
  expect((await orderRow(harness, second.id)).status).toBe("pending");
  expect(stripe.checkoutSessions).toHaveLength(2);
});

test("a second payment of the same link is refunded and reported; the license is issued once", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { term: "perpetual", interval: undefined });
  const token = tokenOf(created);
  await open(s, token, who);
  const first = await currentOrder(created.paymentLink.id);
  await open(s, token, who);
  const second = await currentOrder(created.paymentLink.id);
  const w = world();
  const paidFirst = await w.payOnce(harness, first);
  const paidSecond = await w.payOnce(harness, second);
  await completed(s, w, paidFirst.sessionId);
  await completed(s, w, paidSecond.sessionId);
  expect((await orderRow(harness, first.id)).status).toBe("paid");
  const duplicate = await orderRow(harness, second.id);
  expect([duplicate.status, duplicate.mismatchReason]).toEqual(["mismatch", "duplicate_payment"]);
  expect(stripe.refunds.map((refund) => refund.params.payment_intent)).toEqual([paidSecond.intentId]);
  expect(await linkRow(created.paymentLink.id)).toMatchObject({ status: "paid", orderId: first.id });
  expect((await eventsOf(harness, s.vendorId, "order.mismatch")).map((event) => event.data)).toMatchObject([
    { orderId: second.id, reason: "duplicate_payment", isRetryable: false },
  ]);
  const issued = await harness.db.select().from(licenses).where(eq(licenses.customerId, who.customerId));
  expect(issued).toHaveLength(1);
  await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "charge.refunded",
    object: paidSecond.chargeId,
  });
  expect((await orderRow(harness, second.id)).status).toBe("refunded");
  expect((await licenseOf(issued[0]?.id ?? null)).status).toBe("active");
  await retryDuplicateRefunds(harness.deps);
  expect(stripe.refunds).toHaveLength(1);
});

test("a refund that fails is retried by its job, and a second subscription is canceled at once", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { term: "subscription", interval: "P1M", amount: 9_900 });
  const token = tokenOf(created);
  await open(s, token, who);
  const first = await currentOrder(created.paymentLink.id);
  await open(s, token, who);
  const second = await currentOrder(created.paymentLink.id);
  const w = world();
  const paidFirst = await w.paySubscription(harness, first, harness.clock.now());
  const paidSecond = await w.paySubscription(harness, second, harness.clock.now());
  stripe.failing.set("createRefund", () => true);
  await completed(s, w, paidFirst.sessionId);
  await completed(s, w, paidSecond.sessionId);
  const license = await licenseOf((await orderRow(harness, first.id)).licenseId);
  expect(license.term).toBe("subscription");
  const [kept] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paidFirst.subscriptionId));
  expect(kept?.licenseId).toBe(license.id);
  expect(stripe.canceledSubscriptions.map((entry) => entry.id)).toEqual([paidSecond.subscriptionId]);
  expect(stripe.refunds).toHaveLength(0);
  stripe.failing.delete("createRefund");
  await retryDuplicateRefunds(harness.deps);
  expect(stripe.refunds.map((refund) => refund.params.payment_intent)).toEqual([paidSecond.first.intentId]);
  await retryDuplicateRefunds(harness.deps);
  expect(stripe.refunds).toHaveLength(1);
});

test("an expired or canceled link answers like an unknown one, and the job records the expiry", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const expiring = await createLink(s, who, { expiresInDays: 1 });
  const canceled = await createLink(s, who);
  const cancel = await harness.request(sales(s), "POST", `/v1/payment-links/${canceled.paymentLink.id}/cancel`);
  expect([cancel.status, (cancel.json as { status: string }).status]).toEqual([200, "canceled"]);
  const again = await harness.request(sales(s), "POST", `/v1/payment-links/${canceled.paymentLink.id}/cancel`);
  expect(again.status).toBe(409);
  harness.clock.advance(2 * 86_400_000);
  expect((await harness.request(sales(s), "GET", `/v1/payment-links/${expiring.paymentLink.id}`)).json).toMatchObject({
    status: "expired",
  });
  for (const created of [expiring, canceled]) {
    for (const method of ["GET", "POST"]) {
      const answer = await store(s, method, `/v1/store/pay/${tokenOf(created)}`, who.cookie);
      expect([answer.status, (answer.json as { code: string }).code]).toEqual([401, "invalid_token"]);
    }
  }
  await expirePaymentLinks(harness.deps);
  expect((await linkRow(expiring.paymentLink.id)).status).toBe("expired");
  expect((await eventsOf(harness, s.vendorId, "payment_link.expired")).map((event) => event.data)).toEqual([
    { paymentLinkId: expiring.paymentLink.id },
  ]);
  expect(stripe.checkoutSessions).toHaveLength(0);
});

test("with the store and the portal off a link still signs the contact in and pays; links off closes the open ones", async () => {
  const s = await linkShop({ storeEnabled: false, checkoutEnabled: false, portalEnabled: false });
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who);
  const token = tokenOf(created);
  const origin = `http://${s.host}`;
  const magic = await harness.request(
    null,
    "POST",
    `${origin}/v1/store/auth/magic-link`,
    { email: who.email },
    { headers: { origin, "x-store-mode": "test" } },
  );
  expect(magic.status).toBe(200);
  expect((await store(s, "GET", `/v1/store/${s.slug}/catalog`)).status).toBe(404);
  expect((await open(s, token, who)).status).toBe("checkout");
  await harness.db
    .update(storeSettings)
    .set({ paymentLinksEnabled: false, storeEnabled: true })
    .where(and(eq(storeSettings.vendorId, s.vendorId), eq(storeSettings.productId, s.productId)));
  const closed = await store(s, "POST", `/v1/store/pay/${token}`, who.cookie);
  expect([closed.status, (closed.json as { code: string }).code]).toEqual([409, "payment_links_disabled"]);
});

test("resend rotates the token: the old URL stops working and the new one is emailed", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { sendEmail: false });
  const resent = await harness.request(sales(s), "POST", `/v1/payment-links/${created.paymentLink.id}/resend`);
  expect(resent.status).toBe(200);
  const fresh = resent.json as Created;
  expect(fresh.url).not.toBe(created.url);
  expect(await lastEmailText(s.vendorId)).toContain(fresh.url);
  expect((await store(s, "GET", `/v1/store/pay/${tokenOf(created)}`)).status).toBe(401);
  expect((await store(s, "GET", `/v1/store/pay/${tokenOf(fresh)}`)).status).toBe(200);
});

test("a quote on an existing license renews it in place with the quoted terms", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const first = await createLink(s, who);
  await open(s, tokenOf(first), who);
  const w = world();
  const firstOrder = await currentOrder(first.paymentLink.id);
  await completed(s, w, (await w.payOnce(harness, firstOrder)).sessionId);
  const licenseId = (await orderRow(harness, firstOrder.id)).licenseId ?? "";
  const renewal = await createLink(s, who, { licenseId, amount: 100_000 });
  expect((await store(s, "GET", `/v1/store/pay/${tokenOf(renewal)}`)).json).toMatchObject({
    quote: { isRenewal: true },
  });
  await open(s, tokenOf(renewal), who);
  const renewalOrder = await currentOrder(renewal.paymentLink.id);
  await completed(s, w, (await w.payOnce(harness, renewalOrder)).sessionId);
  expect((await orderRow(harness, renewalOrder.id)).licenseId).toBe(licenseId);
  const license = await licenseOf(licenseId);
  expect(license.contractEndsAt?.toISOString()).toBe(new Date("2028-01-01T00:00:00.000Z").toISOString());
  const issued = await harness.db.select().from(licenses).where(eq(licenses.customerId, who.customerId));
  expect(issued).toHaveLength(1);
  const others = await harness.db.select().from(orders).where(eq(orders.licenseId, licenseId));
  expect(others.map((order) => order.status).sort()).toEqual(["paid", "paid"]);
});

test("canceling a link expires its open session and order; a payment that still arrives is refunded, never fulfilled", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { term: "perpetual", interval: undefined });
  await open(s, tokenOf(created), who);
  const order = await currentOrder(created.paymentLink.id);
  const cancel = await harness.request(sales(s), "POST", `/v1/payment-links/${created.paymentLink.id}/cancel`);
  expect([cancel.status, (cancel.json as { status: string }).status]).toEqual([200, "canceled"]);
  expect(stripe.expiredSessions.map((entry) => entry.id)).toEqual([order.stripeCheckoutSessionId ?? ""]);
  expect((await orderRow(harness, order.id)).status).toBe("expired");
  const w = world();
  const late = await w.payOnce(harness, order);
  await completed(s, w, late.sessionId);
  const after = await orderRow(harness, order.id);
  expect([after.status, after.mismatchReason, after.licenseId]).toEqual(["mismatch", "link_canceled", null]);
  expect(stripe.refunds.map((refund) => refund.params.payment_intent)).toEqual([late.intentId]);
  expect((await linkRow(created.paymentLink.id)).status).toBe("canceled");
  expect(await harness.db.select().from(licenses).where(eq(licenses.customerId, who.customerId))).toHaveLength(0);
  await retryDuplicateRefunds(harness.deps);
  expect(stripe.refunds).toHaveLength(1);
});

test("a link whose session was already paid cannot be canceled and is fulfilled", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who, { term: "perpetual", interval: undefined });
  await open(s, tokenOf(created), who);
  const order = await currentOrder(created.paymentLink.id);
  const w = world();
  const paid = await w.payOnce(harness, order);
  const cancel = await harness.request(sales(s), "POST", `/v1/payment-links/${created.paymentLink.id}/cancel`);
  expect([cancel.status, (cancel.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  expect((await linkRow(created.paymentLink.id)).status).toBe("open");
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  await completed(s, w, paid.sessionId);
  expect((await orderRow(harness, order.id)).status).toBe("paid");
  expect(await eventsOf(harness, s.vendorId, "payment_link.canceled")).toHaveLength(0);
});

test("turning payment links off expires their open sessions; a Stripe failure is retried by the job", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const created = await createLink(s, who);
  await open(s, tokenOf(created), who);
  const order = await currentOrder(created.paymentLink.id);
  await expireSwitchedOffSessions(harness.deps);
  expect(stripe.expiredSessions).toHaveLength(0);
  const off = await harness.request(s.owner, "PATCH", `/v1/store-settings/${s.productId}`, {
    paymentLinksEnabled: false,
  });
  expect(off.status).toBe(200);
  stripe.failing.set("expireCheckoutSession", () => true);
  await expireSwitchedOffSessions(harness.deps);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  stripe.failing.delete("expireCheckoutSession");
  await expireSwitchedOffSessions(harness.deps);
  expect(stripe.expiredSessions.map((entry) => entry.id)).toEqual([order.stripeCheckoutSessionId ?? ""]);
  expect((await orderRow(harness, order.id)).status).toBe("expired");
  expect((await eventsOf(harness, s.vendorId, "order.expired")).map((event) => event.data)).toEqual([
    { orderId: order.id },
  ]);
  await expireSwitchedOffSessions(harness.deps);
  expect(stripe.expiredSessions).toHaveLength(1);
});

test("a subscription link never shortens a contract the customer already paid, at creation, at pay or at fulfillment", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const fixed = await createLink(s, who);
  await open(s, tokenOf(fixed), who);
  const w = world();
  const fixedOrder = await currentOrder(fixed.paymentLink.id);
  await completed(s, w, (await w.payOnce(harness, fixedOrder)).sessionId);
  const licenseId = (await orderRow(harness, fixedOrder.id)).licenseId ?? "";
  const paidUntil = new Date("2027-01-01T00:00:00.000Z");
  expect((await licenseOf(licenseId)).contractEndsAt?.toISOString()).toBe(paidUntil.toISOString());
  const monthly = { licenseId, term: "subscription", interval: "P1M", amount: 9_900 };
  const refused = await harness.request(sales(s), "POST", "/v1/payment-links", {
    customerId: who.customerId,
    contactEmail: who.email,
    planId: s.planId,
    ...monthly,
  });
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  const setContract = (at: Date) =>
    harness.db.update(licenses).set({ contractEndsAt: at }).where(eq(licenses.id, licenseId));
  await setContract(addDays(harness.clock.now(), 10));
  const renewal = await createLink(s, who, monthly);
  await setContract(paidUntil);
  const late = await store(s, "POST", `/v1/store/pay/${tokenOf(renewal)}`, who.cookie);
  expect([late.status, (late.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  await setContract(addDays(harness.clock.now(), 10));
  await open(s, tokenOf(renewal), who);
  const renewalOrder = await currentOrder(renewal.paymentLink.id);
  const paid = await w.paySubscription(harness, renewalOrder, harness.clock.now());
  await setContract(paidUntil);
  await completed(s, w, paid.sessionId);
  const after = await orderRow(harness, renewalOrder.id);
  expect([after.status, after.mismatchReason]).toEqual(["mismatch", "invalid_terms"]);
  expect((await licenseOf(licenseId)).contractEndsAt?.toISOString()).toBe(paidUntil.toISOString());
  const retried = await harness.request(s.owner, "POST", `/v1/orders/${renewalOrder.id}/retry`);
  expect([retried.status, (retried.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  expect((await licenseOf(licenseId)).contractEndsAt?.toISOString()).toBe(paidUntil.toISOString());
  await setContract(addDays(harness.clock.now(), 10));
  expect((await harness.request(s.owner, "POST", `/v1/orders/${renewalOrder.id}/retry`)).status).toBe(200);
  const renewed = await licenseOf(licenseId);
  expect(renewed.term).toBe("subscription");
  expect(renewed.contractEndsAt?.getTime() ?? 0).toBeGreaterThan(addDays(harness.clock.now(), 10).getTime());
});

test("a link refuses a currency Stripe does not take and an amount that is not a multiple of the currency step", async () => {
  const s = await linkShop();
  const who = await newBuyer(harness, s, random);
  const post = (body: Record<string, unknown>) =>
    harness.request(sales(s), "POST", "/v1/payment-links", {
      customerId: who.customerId,
      contactEmail: who.email,
      planId: s.planId,
      term: "perpetual",
      ...body,
    });
  const unknown = await post({ currency: "xyz", amount: 1000 });
  expect([unknown.status, (unknown.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  const uneven = await post({ currency: "kwd", amount: 1005 });
  expect([uneven.status, (uneven.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  const even = await post({ currency: "kwd", amount: 1010 });
  expect(even.status).toBe(201);
  expect(await harness.db.select().from(paymentLinks).where(eq(paymentLinks.customerId, who.customerId))).toHaveLength(
    1,
  );
});

test("paying again while the payment of the link arrives ends without a server error", async () => {
  const s = await linkShop();
  const w = world();
  for (let round = 0; round < 5; round += 1) {
    const who = await newBuyer(harness, s, random);
    const created = await createLink(s, who, { term: "perpetual", interval: undefined });
    const token = tokenOf(created);
    await open(s, token, who);
    const order = await currentOrder(created.paymentLink.id);
    const paid = await w.payOnce(harness, order);
    const [again, delivered] = await Promise.all([
      store(s, "POST", `/v1/store/pay/${token}`, who.cookie),
      deliver(harness, stripe, s.connectionId, {
        id: w.id("evt"),
        type: "checkout.session.completed",
        object: paid.sessionId,
      }),
    ]);
    expect([again.status, delivered.status]).toEqual([200, 200]);
    expect((await orderRow(harness, order.id)).status).toBe("paid");
  }
});

test("the notice of a second payment or of a payment after canceling says it is refunded on its own", () => {
  const entry = NOTICES["order.mismatch"];
  for (const reason of ["duplicate_payment", "link_canceled"]) {
    const rendered = entry.render(
      {
        data: { orderId: "ord_1", reason, isRetryable: false, amount: 100, currency: "usd" },
        severity: "critical",
        subject: { type: "order", ref: "ord_1", name: "Acme" },
        mode: "live",
        locale: "en",
      },
      (message, values) => translate("en", message, values),
    );
    expect(rendered.text).toContain("refunded");
    expect(rendered.text).not.toContain("by hand");
  }
});
