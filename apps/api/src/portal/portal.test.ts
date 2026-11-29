import { beforeEach, expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { paymentProviders } from "@marquekey/db/providers";
import { storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeContact } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import type { LicenseRow } from "@marquekey/db/testing/licenses.factory";
import { makeProviderSubscription } from "@marquekey/db/testing/providers.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { STORE_MODE_HEADER } from "../infra/host-routing.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeProviders } from "../infra/testing/providers.fake.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { runDueSyncs } from "../stripe-events/stripe-events.sync.ts";
import {
  type Buyer,
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("portal");
const random = seededRandom("portal");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const world = () => new StripeWorld(stripe, `p${worlds++}x`);

type World = ReturnType<typeof world>;

function call(s: Shop, who: Pick<Buyer, "cookie">, method: string, path: string, body?: unknown, surface?: "portal") {
  return harness.request(null, method, `http://${s.host}${path}`, body, {
    headers: {
      origin: `http://${s.host}`,
      cookie: who.cookie,
      ...(surface ? { "x-store-surface": surface } : {}),
    },
  });
}

async function priceSupport(s: Shop) {
  const listed = await harness.request(s.owner, "GET", `/v1/support-levels?productId=${s.productId}`);
  const levels = (listed.json as { data: { id: string; slug: string }[] }).data;
  const prices: Record<string, number> = { standard: 5000, priority: 15_000, business: 30_000 };
  for (const level of levels.filter((entry) => prices[entry.slug] !== undefined)) {
    const patched = await harness.request(s.owner, "PATCH", `/v1/support-levels/${level.id}`, {
      monthlyAmount: prices[level.slug],
    });
    expect(patched.status).toBe(200);
  }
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

async function maxOf(id: string) {
  const [row] = await harness.db.select().from(licenseOverrides).where(eq(licenseOverrides.licenseId, id));
  return row?.maxActivations ?? null;
}

async function commercialOf(id: string) {
  const [row] = await harness.db.select().from(licenseCommercial).where(eq(licenseCommercial.licenseId, id));
  return row;
}

async function deliverOk(s: Shop, w: World, type: string, object: string) {
  const response = await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type, object });
  expect(response.status).toBe(200);
}

async function subscribed(s: Shop, who: Buyer, body: Record<string, unknown>) {
  const order = await placeOrder(harness, s, who, body);
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  await runDueSyncs(harness.deps);
  return { w, paid, licenseId, order };
}

async function perpetual(s: Shop, who: Buyer) {
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  const w = world();
  const paid = await w.payOnce(harness, order);
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  return { w, paid, licenseId: (await orderRow(harness, order.id)).licenseId as string };
}

async function renewAndSync(s: Shop, w: World, subscriptionId: string, amount: number) {
  const subscription = stripe.subscriptions.get(subscriptionId);
  const end = subscription?.items.data[0]?.current_period_end ?? 0;
  harness.clock.set(new Date((end + 60) * 1000));
  const renewal = w.renew(subscriptionId, amount, "paid");
  await deliverOk(s, w, "invoice.paid", renewal.invoiceId);
  await runDueSyncs(harness.deps);
}

const monthly = (s: Shop, instances = 1) => ({ storePlanId: s.preset, interval: "P1M", instances });

test("My licenses lists the licenses of the buyer's companies and hides everyone else's", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const stranger = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s, 2));
  const listed = await call(s, who, "GET", "/v1/portal/licenses");
  expect(listed.status).toBe(200);
  const page = listed.json as { data: Record<string, unknown>[]; nextCursor: string | null };
  expect(page.nextCursor).toBeNull();
  expect(page.data).toHaveLength(1);
  expect(page.data[0]).toMatchObject({
    id: licenseId,
    term: "subscription",
    status: "active",
    maxActivations: 2,
    channel: "store",
    interval: "P1M",
    isManager: true,
    canChange: true,
    canManageBilling: true,
    canAddSupport: false,
    subscription: { status: "active", cancelAtPeriodEnd: false },
    supportSubscription: null,
  });
  expect(page.data[0]?.keyPrefix).toEqual(expect.stringMatching(/^mk_lic_test_/));
  expect(((await call(s, stranger, "GET", "/v1/portal/licenses")).json as { data: unknown[] }).data).toEqual([]);
  expect((await call(s, stranger, "GET", `/v1/portal/licenses/${licenseId}`)).status).toBe(404);
  expect((await call(s, { cookie: "" }, "GET", "/v1/portal/licenses")).json).toMatchObject({ code: "invalid_token" });
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({ id: licenseId });
});

test("with the portal off the portal host lists nothing and answers portal_disabled while the store still lists", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  await harness.db.update(storeSettings).set({ portalEnabled: false }).where(eq(storeSettings.productId, s.productId));
  const listed = await call(s, who, "GET", "/v1/portal/licenses", undefined, "portal");
  expect(listed.status).toBe(404);
  expect(listed.json).toMatchObject({ code: "portal_disabled" });
  const detail = await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`, undefined, "portal");
  expect(detail.status).toBe(404);
  expect(detail.json).toMatchObject({ code: "portal_disabled" });
  const prefixOf = async () =>
    ((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json as { keyPrefix: string }).keyPrefix;
  const before = await prefixOf();
  const sent = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/send-key`, undefined, "portal");
  expect(sent.status).toBe(404);
  expect(sent.json).toMatchObject({ code: "portal_disabled" });
  expect(await prefixOf()).toBe(before);
  const options = await call(s, who, "GET", `/v1/portal/licenses/${licenseId}/change-options`, undefined, "portal");
  expect(options.json).toMatchObject({ code: "portal_disabled" });
  const store = await call(s, who, "GET", "/v1/portal/licenses");
  expect((store.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([licenseId]);
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).status).toBe(200);
});

test("the product filter of My licenses returns only that product's licenses", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  const own = await call(s, who, "GET", `/v1/portal/licenses?product=${s.slug}`);
  expect((own.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([licenseId]);
  const other = await call(s, who, "GET", "/v1/portal/licenses?product=no-such-product");
  expect((other.json as { data: unknown[] }).data).toEqual([]);
  const detail = await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`);
  expect((detail.json as { placesInUse: number }).placesInUse).toBe(0);
});

test("the change options come from the license's product through the portal", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  await harness.db.update(storeSettings).set({ portalEnabled: true }).where(eq(storeSettings.productId, s.productId));
  const options = await call(s, who, "GET", `/v1/portal/licenses/${licenseId}/change-options`, undefined, "portal");
  expect(options.status).toBe(200);
  expect(options.json).toMatchObject({
    currency: expect.any(String),
    intervals: expect.arrayContaining([expect.objectContaining({ interval: "P1M" })]),
    supportLevels: expect.any(Array),
  });
  const stranger = await newBuyer(harness, s, random);
  expect((await call(s, stranger, "GET", `/v1/portal/licenses/${licenseId}/change-options`)).status).toBe(404);
});

test("Send to my email rotates the key and mails only the buyer, and a viewer cannot manage", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  const license = await licenseOf(licenseId);
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, license.customerId));
  if (!customer) {
    throw new Error("no customer");
  }
  await makeContact(s.ctx, { customer, email: "colleague@example.test" });
  const before = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  const sent = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/send-key`);
  expect(sent.json).toEqual({ sentTo: [who.email] });
  const after = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  expect(after.length - before.length).toBe(1);
  expect((await eventsOf(harness, s.vendorId, "license.key_sent")).map((row) => row.actorType)).toEqual([
    "store_customer",
  ]);
  const crossSite = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/licenses/${licenseId}/send-key`,
    undefined,
    {
      headers: { origin: "http://elsewhere.test", cookie: who.cookie },
    },
  );
  expect(crossSite.json).toMatchObject({ code: "forbidden" });
  const viewer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: viewer.email, portalRole: "viewer" });
  const seen = await call(s, viewer, "GET", `/v1/portal/licenses/${licenseId}`);
  expect(seen.json).toMatchObject({ isManager: false, canChange: false, canManageBilling: false });
  expect((await call(s, viewer, "POST", `/v1/portal/licenses/${licenseId}/send-key`)).json).toMatchObject({
    code: "portal_forbidden",
  });
});

test("invoices are read live from Stripe and the billing portal opens with the connection's configuration", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId, paid } = await subscribed(s, who, monthly(s));
  const customer = stripe.subscriptions.get(paid.subscriptionId)?.customer ?? "";
  const invoice = (id: string, status: "paid" | "draft", created: number) => ({
    id,
    number: `INV-${id}`,
    status,
    amount_due: 4900,
    amount_paid: status === "paid" ? 4900 : 0,
    currency: "usd",
    created,
    hosted_invoice_url: `https://invoice.stripe.test/${id}`,
    invoice_pdf: null,
  });
  stripe.customerInvoices.set(customer, [
    invoice("in_old", "paid", 1000),
    invoice("in_new", "paid", 2000),
    invoice("in_draft", "draft", 3000),
  ]);
  const listed = await call(s, who, "GET", "/v1/portal/invoices");
  expect((listed.json as { data: { id: string }[] }).data.map((entry) => entry.id)).toEqual(["in_new", "in_old"]);
  expect((listed.json as { data: unknown[] }).data[0]).toMatchObject({
    amount: 4900,
    hostedUrl: "https://invoice.stripe.test/in_new",
  });
  const opened = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/billing-portal`);
  expect(opened.json).toEqual({ url: expect.stringMatching(/^https:\/\/billing\.stripe\.test\//) });
  const [session] = stripe.billingPortalSessions;
  expect(session?.params).toMatchObject({ customer, return_url: `http://${s.host}/licenses` });
  expect(String(session?.params.configuration)).toMatch(/^bpc_/);
});

test("the billing portal of the portal comes back to the licenses of the product with the portal base path", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  await harness.db.update(storeSettings).set({ portalEnabled: true }).where(eq(storeSettings.productId, s.productId));
  expect(
    (await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/billing-portal`, undefined, "portal")).status,
  ).toBe(200);
  const host = `portal-${licenseId.slice(-8).toLowerCase()}.billing-return.test`;
  const brand = await makeBrand(s.ctx, { isDefault: false });
  await makeBrandDomain(s.ctx, { brand, host, purpose: "portal", status: "verified", verifiedAt: harness.clock.now() });
  const own = await harness.request(
    null,
    "POST",
    `http://${host}/v1/portal/licenses/${licenseId}/billing-portal`,
    undefined,
    {
      headers: { origin: `http://${host}`, cookie: who.cookie, [STORE_MODE_HEADER]: "test" },
    },
  );
  expect(own.status).toBe(200);
  expect(stripe.billingPortalSessions.map((session) => session.params.return_url)).toEqual([
    `http://${s.host}/portal/${s.slug}`,
    `http://${host}/test/${s.slug}`,
  ]);
});

test("an upgrade is charged at once and applies now; a declined card changes nothing", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId, paid } = await subscribed(s, who, monthly(s, 1));
  const path = `/v1/portal/licenses/${licenseId}/subscription`;
  const preview = await call(s, who, "POST", `${path}/preview`, { instances: 3 });
  expect(preview.json).toMatchObject({ direction: "up", amountDueNow: 9800, newIntervalAmount: 14_700 });
  stripe.declinedSubscriptions.add(paid.subscriptionId);
  const declined = await call(s, who, "POST", `${path}/change`, { instances: 3 });
  expect(declined.json).toMatchObject({ code: "payment_failed" });
  expect(await maxOf(licenseId)).toBeNull();
  const [failed] = await harness.db
    .select()
    .from(orders)
    .where(and(eq(orders.licenseId, licenseId), eq(orders.kind, "change")));
  expect(failed?.status).toBe("failed");
  stripe.declinedSubscriptions.clear();
  const changed = await call(s, who, "POST", `${path}/change`, { instances: 3 });
  expect(changed.json).toMatchObject({ kind: "change", status: "paid", effectiveAt: null, amount: 9800 });
  const changeId = (changed.json as { id: string }).id;
  expect((await orderRow(harness, changeId)).terms).toMatchObject({ periodAmount: 14_700 });
  const paidEvents = await eventsOf(harness, s.vendorId, "order.paid");
  expect(paidEvents.find((row) => (row.data as { orderId: string }).orderId === changeId)?.data).toMatchObject({
    amount: 9800,
  });
  expect(await maxOf(licenseId)).toBe(3);
  expect(await commercialOf(licenseId)).toMatchObject({ priceAmount: 14_700 });
  const update = stripe.subscriptionUpdates.at(-1);
  expect(update?.params).toMatchObject({
    proration_behavior: "always_invoice",
    payment_behavior: "error_if_incomplete",
    metadata: { orderId: (changed.json as { id: string }).id },
    items: [{ quantity: 3, price_data: { unit_amount: 4900 } }],
  });
  expect(update?.idempotencyKey).toBe((changed.json as { id: string }).id);
  expect((await licenseOf(licenseId)).scheduledMaxActivations).toBeNull();
});

test("a downgrade waits for the period end with scheduled_max_activations, and a second change waits for it", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId, paid, w } = await subscribed(s, who, monthly(s, 3));
  const path = `/v1/portal/licenses/${licenseId}/subscription`;
  const preview = await call(s, who, "POST", `${path}/preview`, { instances: 1 });
  const periodEnd = new Date(
    (stripe.subscriptions.get(paid.subscriptionId)?.items.data[0]?.current_period_end ?? 0) * 1000,
  );
  expect(preview.json).toMatchObject({ direction: "down", amountDueNow: 0, effectiveAt: periodEnd.toISOString() });
  const changed = await call(s, who, "POST", `${path}/change`, { instances: 1 });
  expect(changed.json).toMatchObject({ status: "paid", effectiveAt: periodEnd.toISOString(), amount: 0 });
  const downId = (changed.json as { id: string }).id;
  expect((await orderRow(harness, downId)).terms).toMatchObject({ periodAmount: 4900 });
  const paidDown = await eventsOf(harness, s.vendorId, "order.paid");
  expect(paidDown.find((row) => (row.data as { orderId: string }).orderId === downId)?.data).toMatchObject({
    amount: 0,
  });
  expect(stripe.subscriptionUpdates.at(-1)?.params).toMatchObject({ proration_behavior: "none" });
  expect(stripe.subscriptionUpdates.at(-1)?.params.payment_behavior).toBeUndefined();
  expect(await maxOf(licenseId)).toBe(3);
  expect((await licenseOf(licenseId)).scheduledMaxActivations).toBe(1);
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({
    canChange: false,
    scheduledChange: { instances: 1, effectiveAt: periodEnd.toISOString() },
  });
  expect((await call(s, who, "POST", `${path}/change`, { instances: 2 })).json).toMatchObject({
    code: "change_in_progress",
  });
  await runDueSyncs(harness.deps);
  expect(await maxOf(licenseId)).toBe(3);
  await renewAndSync(s, w, paid.subscriptionId, 4900);
  expect(await maxOf(licenseId)).toBeNull();
  expect((await licenseOf(licenseId)).scheduledMaxActivations).toBeNull();
  const [applied] = await harness.db
    .select()
    .from(orders)
    .where(eq(orders.id, (changed.json as { id: string }).id));
  expect(applied?.terms).toMatchObject({ change: { appliedAt: harness.clock.now().toISOString() } });
  expect(await commercialOf(licenseId)).toMatchObject({ priceAmount: 4900 });
});

test("a shorter period is a downgrade from the paid period end and mixing directions is refused", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId, paid } = await subscribed(s, who, { storePlanId: s.preset, interval: "P1Y", instances: 2 });
  const path = `/v1/portal/licenses/${licenseId}/subscription`;
  expect((await call(s, who, "POST", `${path}/change`, { instances: 3, interval: "P1M" })).json).toMatchObject({
    code: "mixed_change",
  });
  expect((await call(s, who, "POST", `${path}/change`, { instances: 2 })).json).toMatchObject({
    code: "invalid_terms",
  });
  const end = stripe.subscriptions.get(paid.subscriptionId)?.items.data[0]?.current_period_end;
  const changed = await call(s, who, "POST", `${path}/change`, { interval: "P1M" });
  expect(changed.json).toMatchObject({ status: "paid" });
  expect(stripe.subscriptionUpdates.at(-1)?.params).toMatchObject({ proration_behavior: "none", trial_end: end });
});

test("fewer instances than the ones holding a place is refused with too_many_activations", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s, 3));
  const license = (await licenseOf(licenseId)) as unknown as LicenseRow;
  await makeActivation(s.ctx, { license });
  await makeActivation(s.ctx, { license });
  const changed = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/subscription/change`, {
    instances: 1,
  });
  expect(changed.json).toMatchObject({ code: "too_many_activations" });
  expect(stripe.subscriptionUpdates).toHaveLength(0);
});

test("support moves with the change: the included level is free and leaving a paid level is a downgrade", async () => {
  const s = await openShop(harness, random);
  await priceSupport(s);
  const terms = await harness.request(s.owner, "PUT", `/v1/plans/${s.planId}/store-terms`, {
    allowsOffline: false,
    offlineMinInterval: null,
    includedSupportLevel: "standard",
    perpetualIncludedInstances: null,
  });
  expect(terms.status).toBe(200);
  const who = await newBuyer(harness, s, random);
  const { licenseId, paid, w } = await subscribed(s, who, { ...monthly(s), supportLevel: "priority" });
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "priority", supportAmount: 10_000 });
  const path = `/v1/portal/licenses/${licenseId}/subscription`;
  const up = await call(s, who, "POST", `${path}/change`, { supportLevel: "business" });
  expect(up.json).toMatchObject({ status: "paid", effectiveAt: null });
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "business", supportAmount: 25_000 });
  const supportItem = stripe.subscriptions.get(paid.subscriptionId)?.items.data[1];
  expect(supportItem?.price.unit_amount).toBe(25_000);
  expect(stripe.products.at(-1)?.params).toMatchObject({ metadata: { item: "support", level: "business" } });
  const down = await call(s, who, "POST", `${path}/change`, { supportLevel: "standard" });
  expect(down.json).toMatchObject({ status: "paid" });
  expect(stripe.subscriptionUpdates.at(-1)?.params.items).toEqual([
    expect.objectContaining({ quantity: 1 }),
    { id: supportItem?.id, deleted: true },
  ]);
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "business" });
  await renewAndSync(s, w, paid.subscriptionId, 4900);
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "standard", supportAmount: 0 });
});

test("a change to a dearer preset is an upgrade that changes the plan at once", async () => {
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who, monthly(s));
  const plan = await harness.request(s.owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: `team-${worlds}`,
    name: "Team",
    features: ["reports", "audit"],
  });
  const planId = (plan.json as { id: string }).id;
  await harness.request(s.owner, "POST", "/v1/prices", {
    productId: s.productId,
    kind: "plan",
    planId,
    monthlyAmount: 9900,
  });
  const preset = await harness.request(s.owner, "POST", "/v1/store-plans", {
    productId: s.productId,
    planId,
    nameLabels: { en: "Team" },
    isPublished: true,
  });
  const storePlanId = (preset.json as { id: string }).id;
  const changed = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/subscription/change`, { storePlanId });
  expect(changed.json).toMatchObject({ status: "paid", effectiveAt: null });
  expect((await licenseOf(licenseId)).planId).toBe(planId);
  expect(await commercialOf(licenseId)).toMatchObject({ storePlanId, priceAmount: 9900 });
});

test("a perpetual is extended by the difference and a full refund of the extension takes it back", async () => {
  const s = await openShop(harness, random);
  const addon = await harness.request(s.owner, "POST", "/v1/addons", {
    productId: s.productId,
    kind: "instances",
    unitOnce: 20_000,
    maxUnits: 5,
  });
  expect(addon.status).toBe(201);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({
    canExtend: true,
    canAddSupport: true,
  });
  expect(
    (await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/extension`, { instances: 1 })).json,
  ).toMatchObject({ code: "invalid_quantity" });
  const started = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/extension`, { instances: 3 });
  expect(started.status).toBe(200);
  const order = await orderRow(harness, (started.json as { orderId: string }).orderId);
  expect(order).toMatchObject({ kind: "perpetual_extension", amount: 40_000, licenseId });
  const w = world();
  const paid = await w.payOnce(harness, order);
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  expect((await orderRow(harness, order.id)).status).toBe("paid");
  expect(await maxOf(licenseId)).toBe(3);
  expect(await commercialOf(licenseId)).toMatchObject({ priceAmount: 139_000 });
  w.refund(paid.chargeId);
  await deliverOk(s, w, "charge.refunded", paid.chargeId);
  expect((await orderRow(harness, order.id)).status).toBe("refunded");
  expect(await maxOf(licenseId)).toBeNull();
  expect(await commercialOf(licenseId)).toMatchObject({ priceAmount: 99_000 });
  expect((await licenseOf(licenseId)).status).toBe("active");
  const dispute = w.dispute(paid.chargeId);
  await deliverOk(s, w, "charge.dispute.created", dispute);
  expect(await maxOf(licenseId)).toBeNull();
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, s.vendorId), eq(notificationEvents.type, "payment.refunded")));
  expect(notices.map((row) => (row.data as { outcome: string }).outcome)).toEqual(["reverted"]);
});

test("a perpetual without an instances add-on extends only by its limit add-ons, and without any it is not extended", async () => {
  const s = await openShop(harness, random);
  const patched = await harness.request(s.owner, "PATCH", `/v1/plans/${s.planId}`, { limits: { seats: 5 } });
  expect(patched.status).toBe(200);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  const optionsOf = async () =>
    (await call(s, who, "GET", `/v1/portal/licenses/${licenseId}/change-options`)).json as {
      instancesMax: number;
      perpetualAddons: { id: string; units: number; maxUnits: number; unitOnce: number }[];
    };
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({ canExtend: false });
  expect(await optionsOf()).toMatchObject({ instancesMax: 1, perpetualAddons: [] });
  const seats = await harness.request(s.owner, "POST", "/v1/addons", {
    productId: s.productId,
    kind: "limit",
    limitKey: "seats",
    unitMonthly: 500,
    unitOnce: 3000,
    maxUnits: 10,
  });
  expect(seats.status).toBe(201);
  const addonId = (seats.json as { id: string }).id;
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({ canExtend: true });
  expect(await optionsOf()).toMatchObject({
    instancesMax: 1,
    perpetualAddons: [{ id: addonId, units: 0, maxUnits: 10, unitOnce: 3000 }],
  });
  const started = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/extension`, {
    instances: 1,
    addons: [{ addonId, units: 2 }],
  });
  expect(started.status).toBe(200);
  const order = await orderRow(harness, (started.json as { orderId: string }).orderId);
  expect(order).toMatchObject({ kind: "perpetual_extension", amount: 6000, licenseId });
  await harness.db
    .update(licenseCommercial)
    .set({ addons: { limit: { gone: 1 } } })
    .where(eq(licenseCommercial.licenseId, licenseId));
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({ canExtend: false });
  expect(await optionsOf()).toMatchObject({ instancesMax: 1, perpetualAddons: [] });
});

test("a checkout opened from the portal comes back to the license page and one from the store to its order", async () => {
  const s = await openShop(harness, random);
  await priceSupport(s);
  await harness.db.update(storeSettings).set({ portalEnabled: true }).where(eq(storeSettings.productId, s.productId));
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  const support = (id: string) => `/v1/portal/licenses/${id}/support`;
  expect((await call(s, who, "POST", support(licenseId), { supportLevel: "priority" }, "portal")).status).toBe(200);
  const page = `http://${s.host}/portal/${s.slug}/licenses/${licenseId}`;
  expect(stripe.checkoutSessions.at(-1)?.params).toMatchObject({ success_url: page, cancel_url: page });
  const other = await perpetual(s, who);
  const fromStore = await call(s, who, "POST", support(other.licenseId), { supportLevel: "priority" });
  expect(fromStore.status).toBe(200);
  const orderId = (fromStore.json as { orderId: string }).orderId;
  expect(stripe.checkoutSessions.at(-1)?.params).toMatchObject({
    success_url: `http://${s.host}/${s.slug}/orders/${orderId}`,
    cancel_url: `http://${s.host}/licenses`,
  });
});

test("a perpetual gets yearly support apart; a dispute takes it back to the base level without suspending", async () => {
  const s = await openShop(harness, random);
  await priceSupport(s);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  const started = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/support`, { supportLevel: "priority" });
  expect(started.status).toBe(200);
  const order = await orderRow(harness, (started.json as { orderId: string }).orderId);
  expect(order).toMatchObject({ kind: "support", amount: 144_000 });
  const session = stripe.checkoutSessions.at(-1);
  expect(session?.params).toMatchObject({
    mode: "subscription",
    line_items: [
      { quantity: 1, price_data: { unit_amount: 144_000, recurring: { interval: "month", interval_count: 12 } } },
    ],
  });
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
  const [support] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  expect(support).toMatchObject({ kind: "support", licenseId, status: "active" });
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "priority", supportAmount: 144_000 });
  expect((await call(s, who, "GET", `/v1/portal/licenses/${licenseId}`)).json).toMatchObject({
    canAddSupport: false,
    canChange: true,
    supportSubscription: { status: "active" },
  });
  expect(
    (await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/support`, { supportLevel: "business" })).json,
  ).toMatchObject({ code: "subscription_active" });
  const path = `/v1/portal/licenses/${licenseId}/subscription/change`;
  expect((await call(s, who, "POST", path, { instances: 2 })).json).toMatchObject({ code: "invalid_terms" });
  expect((await call(s, who, "POST", path, { supportLevel: "community" })).json).toMatchObject({
    code: "invalid_terms",
  });
  const up = await call(s, who, "POST", path, { supportLevel: "business" });
  expect(up.json).toMatchObject({ status: "paid" });
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "business", supportAmount: 288_000 });
  const dispute = w.dispute(paid.first.chargeId);
  await deliverOk(s, w, "charge.dispute.created", dispute);
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "community", supportAmount: 0 });
  expect((await licenseOf(licenseId)).status).toBe("active");
  expect(stripe.subscriptionUpdates.at(-1)).toMatchObject({
    id: paid.subscriptionId,
    params: { cancel_at_period_end: true },
  });
});

test("the support of a perpetual ends with its subscription and a full refund takes it back", async () => {
  const s = await openShop(harness, random);
  await priceSupport(s);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  const buy = async () => {
    const started = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/support`, {
      supportLevel: "standard",
    });
    const order = await orderRow(harness, (started.json as { orderId: string }).orderId);
    const w = world();
    const paid = await w.paySubscription(harness, order, harness.clock.now());
    await deliverOk(s, w, "checkout.session.completed", paid.sessionId);
    return { w, paid };
  };
  const first = await buy();
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "standard" });
  const live = stripe.subscriptions.get(first.paid.subscriptionId);
  if (live) {
    live.status = "canceled";
  }
  await deliverOk(s, first.w, "customer.subscription.deleted", first.paid.subscriptionId);
  await runDueSyncs(harness.deps);
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "community", supportAmount: 0 });
  harness.clock.set(addDays(harness.clock.now(), 1));
  const second = await buy();
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "standard" });
  second.w.refund(second.paid.first.chargeId);
  await deliverOk(s, second.w, "charge.refunded", second.paid.first.chargeId);
  expect(await commercialOf(licenseId)).toMatchObject({ supportLevelKey: "community", supportAmount: 0 });
  expect(stripe.subscriptionUpdates.at(-1)).toMatchObject({
    id: second.paid.subscriptionId,
    params: { cancel_at_period_end: true },
  });
});

test("a license of a payment source opens the provider's customer page and never the Stripe one", async () => {
  const providers = new FakeProviders();
  harness.deps.providers = providers;
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await perpetual(s, who);
  providers.addAccount("paddle_apikey_portal", { label: "Acme", environment: "sandbox" });
  const connected = await harness.request(s.owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: "paddle_apikey_portal",
  });
  expect(connected.status).toBe(201);
  const [provider] = await harness.db
    .select()
    .from(paymentProviders)
    .where(eq(paymentProviders.id, (connected.json as { id: string }).id));
  if (!provider) {
    throw new Error("no provider");
  }
  await harness.db
    .update(licenseCommercial)
    .set({ channel: "provider", providerId: provider.id })
    .where(eq(licenseCommercial.licenseId, licenseId));
  const path = `/v1/portal/licenses/${licenseId}`;
  expect((await call(s, who, "GET", path)).json).toMatchObject({ channel: "provider", canManageBilling: false });
  const none = await call(s, who, "POST", `${path}/billing-portal`);
  expect([none.status, (none.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  const license = await licenseOf(licenseId);
  await makeProviderSubscription(s.ctx, {
    provider,
    license,
    externalCustomerId: "ctm_1",
    externalSubscriptionId: "sub_1",
    status: "active",
  });
  expect((await call(s, who, "GET", path)).json).toMatchObject({ canManageBilling: true });
  providers.portalUrls.set("ctm_1", "https://billing.provider.test/ctm_1");
  const opened = await call(s, who, "POST", `${path}/billing-portal`);
  expect(opened.json).toEqual({ url: "https://billing.provider.test/ctm_1" });
  expect(stripe.billingPortalSessions).toHaveLength(0);
  expect(providers.calls.map((entry) => entry.method)).toContain("customerPortalUrl");
});
