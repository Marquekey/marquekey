import { beforeEach, expect, test } from "bun:test";
import { contacts, customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { productHosts } from "@marquekey/db/product-hosts";
import { providerMappings } from "@marquekey/db/providers";
import { storeSettings } from "@marquekey/db/store-settings";
import { storeCustomers } from "@marquekey/db/store-users";
import { stripeCustomers } from "@marquekey/db/stripe";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import {
  makePaymentProvider,
  makeProviderMapping,
  makeProviderSubscription,
} from "@marquekey/db/testing/providers.factory";
import { and, eq } from "drizzle-orm";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { runConcurrently, useHarness } from "../infra/testing.ts";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { orderOfPurchaseToken } from "../provider-purchases/provider-purchases.service.ts";
import { createStoreSession, storeHostOf } from "../store-accounts/store-accounts.session.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";
import type { OrderTerms } from "./orders.checkout.ts";

const harness = useHarness("orders");
const random = seededRandom("orders");
let stripe: FakeStripe;
let counter = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

interface Checkout {
  orderId: string;
  url: string;
  expiresAt: string;
}

async function shop() {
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
  const scope = { vendorId, productId, mode: "test" };
  await harness.db.transaction((tx) => seedSupportLevels(tx, scope, harness.clock.now()));
  const levels = (
    (await harness.request(owner, "GET", `/v1/support-levels?productId=${productId}`)).json as {
      data: { id: string; slug: string }[];
    }
  ).data;
  const standard = levels.find((item) => item.slug === "standard");
  await harness.request(owner, "PATCH", `/v1/support-levels/${standard?.id}`, { monthlyAmount: 5000 });
  const connected = await harness.request(owner, "POST", "/v1/stripe/connections", {
    secretKey: `rk_test_Orders${String(counter++).padStart(4, "0")}${"x".repeat(24)}`,
  });
  expect(connected.status).toBe(201);
  const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
  const host = `shop-${counter++}.orders.test`;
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
  const ctx = fixtureContextOf(harness, "orders", { vendorId, productId, mode: "test" });
  return { ...base, vendorId, ctx, preset, slug, host };
}

type Shop = Awaited<ReturnType<typeof shop>>;

async function buyer(s: Shop, companies: ("manager" | "viewer")[] = ["manager"]) {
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
  const customerIds: string[] = [];
  for (const portalRole of companies) {
    const customer = await makeCustomer(s.ctx, { name: `Company ${counter++}` });
    await makeContact(s.ctx, { customer, email, portalRole });
    customerIds.push(customer.id);
  }
  const host = await storeHostOf(harness.deps, s.host);
  const session = await harness.db.transaction((tx) =>
    createStoreSession(harness.deps, tx, host, row.id, { ip: "203.0.113.9", userAgent: null }),
  );
  return { id: row.id, email, customerIds, cookie: `mk_store_test=${session.cookie}` };
}

type Buyer = Awaited<ReturnType<typeof buyer>>;

function checkout(s: Shop, who: Pick<Buyer, "cookie"> | null, body: unknown, origin = `http://${s.host}`) {
  return harness.request(null, "POST", `http://${s.host}/v1/store/${s.slug}/checkout`, body, {
    headers: { origin, ...(who ? { cookie: who.cookie } : {}) },
  });
}

function orderOf(s: Shop, who: Pick<Buyer, "cookie">, id: string) {
  return harness.request(null, "GET", `http://${s.host}/v1/store/orders/${id}`, undefined, {
    headers: { cookie: who.cookie },
  });
}

async function rowOf(id: string) {
  const [row] = await harness.db.select().from(orders).where(eq(orders.id, id));
  if (!row) {
    throw new Error(`no order ${id}`);
  }
  return row;
}

test("a checkout prices on the server, keeps a pending order and opens one Stripe session keyed by the order", async () => {
  const s = await shop();
  const who = await buyer(s);
  const response = await checkout(s, who, {
    storePlanId: s.preset,
    interval: "P1Y",
    instances: 2,
    supportLevel: "standard",
  });
  expect(response.status).toBe(200);
  const opened = response.json as Checkout;
  const order = await rowOf(opened.orderId);
  const terms = order.terms as unknown as OrderTerms;
  const perInstance = 3920;
  const supportPerMonth = 4000;
  expect(order).toMatchObject({
    status: "pending",
    kind: "subscription",
    amount: (perInstance * 2 + supportPerMonth) * 12,
    currency: "usd",
    customerId: who.customerIds[0],
    storeCustomerId: who.id,
    storePlanId: s.preset,
    licenseId: null,
    stripeCheckoutSessionId: opened.url.split("/").at(-1),
  });
  expect(terms.planId).toBe(s.planId);
  expect(stripe.checkoutSessions).toHaveLength(1);
  const [session] = stripe.checkoutSessions;
  const [stripeCustomer] = await harness.db
    .select()
    .from(stripeCustomers)
    .where(eq(stripeCustomers.customerId, order.customerId));
  expect(session?.idempotencyKey).toBe(order.id);
  expect(session?.params).toMatchObject({
    mode: "subscription",
    customer: stripeCustomer?.stripeCustomerId,
    client_reference_id: order.id,
    metadata: { orderId: order.id },
    subscription_data: { metadata: { orderId: order.id } },
    expires_at: Math.floor(harness.clock.now().getTime() / 1000) + 60 * 60,
    success_url: `http://${s.host}/${s.slug}/orders/${order.id}`,
    line_items: [
      {
        quantity: 2,
        price_data: {
          currency: "usd",
          unit_amount: perInstance * 12,
          recurring: { interval: "month", interval_count: 12 },
        },
      },
      { quantity: 1, price_data: { unit_amount: supportPerMonth * 12 } },
    ],
  });
  expect(stripe.customers).toHaveLength(1);
  expect(stripe.customers[0]?.params).toMatchObject({ email: who.email, metadata: { customerId: order.customerId } });
  expect((await eventsOf(harness, s.vendorId, "order.created")).map((row) => row.data)).toEqual([
    { orderId: order.id, kind: "subscription", amount: order.amount, currency: "usd" },
  ]);
});

test("an amount sent by the client is rejected and never reaches Stripe", async () => {
  const s = await shop();
  const who = await buyer(s);
  const response = await checkout(s, who, { storePlanId: s.preset, interval: "P1M", instances: 1, amount: 1 });
  expect(response.status).toBe(400);
  expect(stripe.checkoutSessions).toHaveLength(0);
  expect(await harness.db.select().from(orders).where(eq(orders.storeCustomerId, who.id))).toHaveLength(0);
});

test("the same request twice, also at once, gives the same order and session; another request a new one", async () => {
  const s = await shop();
  const who = await buyer(s);
  const body = { storePlanId: s.preset, interval: "P1M", instances: 1 };
  const first = await checkout(s, who, body);
  const second = await checkout(s, who, { instances: 1, interval: "P1M", storePlanId: s.preset, addons: [] });
  expect(first.status).toBe(200);
  expect(second.json).toEqual(first.json);
  const parallel = await runConcurrently(5, () => checkout(s, who, body));
  expect(
    new Set(parallel.map((response) => JSON.stringify(response.status === "fulfilled" ? response.value.json : null))),
  ).toEqual(new Set([JSON.stringify(first.json)]));
  expect(new Set(stripe.checkoutSessions.map((session) => session.id)).size).toBe(1);
  const other = await checkout(s, who, { ...body, instances: 2 });
  expect((other.json as Checkout).orderId).not.toBe((first.json as Checkout).orderId);
  harness.clock.advance(61 * 60_000);
  const later = await checkout(s, who, body);
  expect((later.json as Checkout).orderId).not.toBe((first.json as Checkout).orderId);
  expect(stripe.customers).toHaveLength(1);
});

test("a calculator purchase is ordered on the custom plan and a perpetual one as a single payment", async () => {
  const s = await shop();
  const who = await buyer(s);
  const built = await checkout(s, who, { features: ["reports", "audit"], interval: "P1M", instances: 1 });
  expect(built.status).toBe(200);
  const order = await rowOf((built.json as Checkout).orderId);
  expect((order.terms as unknown as OrderTerms).planId).toBe(s.customPlanId);
  expect(order.amount).toBe(7000);
  const perpetual = await checkout(s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  expect(perpetual.status).toBe(200);
  const paid = await rowOf((perpetual.json as Checkout).orderId);
  expect(paid).toMatchObject({ kind: "perpetual", amount: 99_000 });
  expect(stripe.checkoutSessions.at(-1)?.params).toMatchObject({
    mode: "payment",
    payment_intent_data: { metadata: { orderId: paid.id } },
    line_items: [{ quantity: 1, price_data: { unit_amount: 99_000 } }],
  });
});

test("with several companies the buyer chooses one where they manage, or a new company", async () => {
  const s = await shop();
  const who = await buyer(s, ["manager", "viewer"]);
  const [managed, viewed] = who.customerIds;
  const body = { storePlanId: s.preset, interval: "P1M", instances: 1 };
  const unnamed = await checkout(s, who, body);
  expect([unnamed.status, (unnamed.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  expect((await checkout(s, who, { ...body, customerId: viewed })).status).toBe(403);
  const foreign = await buyer(await shop());
  expect((await checkout(s, who, { ...body, customerId: foreign.customerIds[0] })).status).toBe(404);
  const chosen = await checkout(s, who, { ...body, customerId: managed });
  expect((await rowOf((chosen.json as Checkout).orderId)).customerId).toBe(managed as string);
  const fresh = await checkout(s, who, { ...body, companyName: "New Co" });
  const again = await checkout(s, who, { ...body, companyName: "New Co" });
  expect(again.json).toEqual(fresh.json);
  const created = await rowOf((fresh.json as Checkout).orderId);
  const [company] = await harness.db.select().from(customers).where(eq(customers.id, created.customerId));
  expect(company?.name).toBe("New Co");
  const [contact] = await harness.db.select().from(contacts).where(eq(contacts.customerId, created.customerId));
  expect(contact).toMatchObject({ email: who.email, portalRole: "manager" });
});

test("a repurchase targets an ended license or a trial of the company, one pending order at a time", async () => {
  const s = await shop();
  const who = await buyer(s);
  const [customer] = await harness.db
    .select()
    .from(customers)
    .where(eq(customers.id, who.customerIds[0] as string));
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!customer || !plan) {
    throw new Error("no customer or plan");
  }
  const trialLicense = await makeLicense(s.ctx, {
    plan,
    customer,
    term: "trial",
    contractEndsAt: harness.clock.now(),
  });
  const body = { storePlanId: s.preset, interval: "P1M", instances: 1, targetLicenseId: trialLicense.id };
  const first = await checkout(s, who, body);
  expect(first.status).toBe(200);
  expect((await rowOf((first.json as Checkout).orderId)).licenseId).toBe(trialLicense.id);
  const other = await checkout(s, who, { ...body, instances: 2 });
  expect([other.status, (other.json as { code: string }).code]).toEqual([409, "change_in_progress"]);
  harness.clock.advance(61 * 60_000);
  const retried = await checkout(s, who, { ...body, instances: 2 });
  expect(retried.status).toBe(200);
  expect((await rowOf((first.json as Checkout).orderId)).status).toBe("expired");
  const stranger = await buyer(s);
  expect((await checkout(s, stranger, { ...body, instances: 3 })).status).toBe(404);
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, trialLicense.id));
  harness.clock.advance(61 * 60_000);
  const revoked = await checkout(s, who, { ...body, instances: 3 });
  expect((revoked.json as { code: string }).code).toBe("invalid_transition");
});

test("a repurchase of a subscription license whose contract runs past the new period is refused", async () => {
  const s = await shop();
  const who = await buyer(s);
  const [customer] = await harness.db
    .select()
    .from(customers)
    .where(eq(customers.id, who.customerIds[0] as string));
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!customer || !plan) {
    throw new Error("no customer or plan");
  }
  const yearly = await makeLicense(s.ctx, {
    plan,
    customer,
    term: "subscription",
    contractEndsAt: new Date("2026-12-01T00:00:00.000Z"),
  });
  const body = { storePlanId: s.preset, interval: "P1M", instances: 1, targetLicenseId: yearly.id };
  const refused = await checkout(s, who, body);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  expect(await harness.db.select().from(orders).where(eq(orders.licenseId, yearly.id))).toHaveLength(0);
  const yearlyAgain = await checkout(s, who, { ...body, interval: "P1Y" });
  expect(yearlyAgain.status).toBe(200);
  const ended = await makeLicense(s.ctx, {
    plan,
    customer,
    term: "subscription",
    contractEndsAt: harness.clock.now(),
  });
  expect((await checkout(s, who, { ...body, targetLicenseId: ended.id })).status).toBe(200);
});

test("checkout needs the switch, a session and the store origin; a Stripe failure fails the order", async () => {
  const s = await shop();
  const who = await buyer(s);
  const body = { storePlanId: s.preset, interval: "P1M", instances: 1 };
  expect((await checkout(s, null, body)).status).toBe(401);
  expect((await checkout(s, who, body, "http://evil.test")).status).toBe(403);
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: false })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const off = await checkout(s, who, body);
  expect([off.status, (off.json as { code: string }).code]).toEqual([409, "checkout_disabled"]);
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  stripe.failing.set("createCheckoutSession", () => true);
  const failed = await checkout(s, who, body);
  expect(failed.status).toBe(503);
  const [row] = await harness.db.select().from(orders).where(eq(orders.storeCustomerId, who.id));
  expect(row?.status).toBe("failed");
  stripe.failing.clear();
  const retried = await checkout(s, who, body);
  expect(retried.status).toBe(200);
  expect((retried.json as Checkout).orderId).not.toBe(row?.id);
});

test("an order is shown only to the store customer who placed it", async () => {
  const s = await shop();
  const who = await buyer(s);
  const opened = (await checkout(s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 })).json as Checkout;
  const own = await orderOf(s, who, opened.orderId);
  expect(own.status).toBe(200);
  expect(own.json).toMatchObject({ id: opened.orderId, status: "pending", kind: "subscription", amount: 4900 });
  const colleague = await buyer(s);
  const unknown = await orderOf(s, colleague, fixtureId(random, "ord_"));
  const hidden = await orderOf(s, colleague, opened.orderId);
  expect([hidden.status, hidden.json]).toEqual([unknown.status, unknown.json]);
  expect(hidden.status).toBe(404);
});

async function providerShop() {
  const s = await shop();
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: false })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const provider = await makePaymentProvider(s.ctx);
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!plan) {
    throw new Error("no plan");
  }
  const mapping = await makeProviderMapping(s.ctx, {
    provider,
    plan,
    interval: "P1M",
    instances: 2,
    checkoutUrl: "https://pay.example/buy?item=pro",
  });
  return { ...s, provider, mapping, plan };
}

type ProviderShop = Awaited<ReturnType<typeof providerShop>>;

function providerCheckout(
  s: ProviderShop,
  who: Pick<Buyer, "cookie"> | null,
  body: unknown,
  origin = `http://${s.host}`,
) {
  return harness.request(null, "POST", `http://${s.host}/v1/store/${s.slug}/provider-checkout`, body, {
    headers: { origin, ...(who ? { cookie: who.cookie } : {}) },
  });
}

async function companyLicense(s: ProviderShop, who: Buyer) {
  const [customer] = await harness.db
    .select()
    .from(customers)
    .where(eq(customers.id, who.customerIds[0] as string));
  if (!customer) {
    throw new Error("no customer");
  }
  return makeLicense(s.ctx, { plan: s.plan, customer, term: "subscription", contractEndsAt: harness.clock.now() });
}

test("the catalog offers the provider options of a plan only while the Stripe checkout is off", async () => {
  const s = await providerShop();
  const read = async () =>
    (await harness.request(null, "GET", `http://${s.host}/v1/store/${s.slug}/catalog`)).json as {
      providerCheckoutEnabled: boolean;
      plans: {
        providerOptions: { mappingId: string; interval: string | null; perpetual: boolean; instances: number }[];
      }[];
    };
  const off = await read();
  expect(off.providerCheckoutEnabled).toBe(true);
  expect(off.plans.flatMap((plan) => plan.providerOptions)).toEqual([
    { mappingId: s.mapping.id, interval: "P1M", perpetual: false, instances: 2 },
  ]);
  expect(JSON.stringify(off)).not.toContain("pay.example");
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const on = await read();
  expect(on.providerCheckoutEnabled).toBe(false);
  expect(on.plans.flatMap((plan) => plan.providerOptions)).toEqual([]);
});

test("a provider checkout without license or instance gives the loaded URL and no order", async () => {
  const s = await providerShop();
  const response = await providerCheckout(s, null, { mappingId: s.mapping.id });
  expect(response.status).toBe(200);
  expect(response.json).toEqual({ orderId: null, url: "https://pay.example/buy?item=pro" });
  expect(await harness.db.select().from(orders).where(eq(orders.vendorId, s.vendorId))).toHaveLength(0);
  expect((await providerCheckout(s, null, { mappingId: s.mapping.id }, "http://evil.test")).status).toBe(403);
  const unknown = await providerCheckout(s, null, { mappingId: fixtureId(random, "ppm_") });
  expect([unknown.status, (unknown.json as { code: string }).code]).toEqual([422, "not_sold_in_store"]);
  await harness.db.update(providerMappings).set({ enabled: false }).where(eq(providerMappings.id, s.mapping.id));
  expect((await providerCheckout(s, null, { mappingId: s.mapping.id })).status).toBe(422);
});

test("a provider checkout with a license keeps a pending order and tags the URL with a signed token", async () => {
  const s = await providerShop();
  const who = await buyer(s);
  const license = await companyLicense(s, who);
  const body = { mappingId: s.mapping.id, targetLicenseId: license.id };
  expect((await providerCheckout(s, null, body)).status).toBe(401);
  const first = await providerCheckout(s, who, body);
  expect(first.status).toBe(200);
  const { orderId, url } = first.json as { orderId: string; url: string };
  const token = new URL(url).searchParams.get("mk") ?? undefined;
  expect(new URL(url).searchParams.get("item")).toBe("pro");
  expect(orderOfPurchaseToken(harness.deps.config, token)).toBe(orderId);
  expect(orderOfPurchaseToken(harness.deps.config, `${orderId}.forged`)).toBeNull();
  expect(orderOfPurchaseToken(harness.deps.config, `${fixtureId(random, "ord_")}.${token?.split(".")[1]}`)).toBeNull();
  const row = await rowOf(orderId);
  expect(row).toMatchObject({
    status: "pending",
    providerId: s.provider.id,
    externalPurchaseRef: null,
    stripeConnectionId: null,
    licenseId: license.id,
    storeCustomerId: who.id,
    amount: 0,
  });
  const again = await providerCheckout(s, who, body);
  expect((again.json as { orderId: string }).orderId).toBe(orderId);
  expect(await eventsOf(harness, s.vendorId, "order.created")).toHaveLength(1);
});

test("a provider checkout never binds a license of another company or one with a live subscription", async () => {
  const s = await providerShop();
  const who = await buyer(s);
  const stranger = await buyer(s);
  const license = await companyLicense(s, who);
  const foreign = await providerCheckout(s, stranger, { mappingId: s.mapping.id, targetLicenseId: license.id });
  expect(foreign.status).toBe(404);
  expect(await harness.db.select().from(orders).where(eq(orders.vendorId, s.vendorId))).toHaveLength(0);
  await makeProviderSubscription(s.ctx, { provider: s.provider, license });
  const live = await providerCheckout(s, who, { mappingId: s.mapping.id, targetLicenseId: license.id });
  expect([live.status, (live.json as { code: string }).code]).toEqual([409, "subscription_active"]);
});

test("a provider checkout with an instance binds the order to the buyer's company", async () => {
  const s = await providerShop();
  const who = await buyer(s);
  const instance = "A".repeat(43);
  const response = await providerCheckout(s, who, { mappingId: s.mapping.id, instance });
  expect(response.status).toBe(200);
  const row = await rowOf((response.json as { orderId: string }).orderId);
  expect(row.customerId).toBe(who.customerIds[0] as string);
  expect((row.terms as { request: { instance: string } }).request.instance).toBe(instance);
});

test("a provider checkout is closed while Stripe sells the product", async () => {
  const s = await providerShop();
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const response = await providerCheckout(s, null, { mappingId: s.mapping.id });
  expect([response.status, (response.json as { code: string }).code]).toEqual([409, "stripe_checkout_active"]);
});
