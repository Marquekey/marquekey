import { afterEach, beforeEach, expect, test } from "bun:test";
import { brands } from "@marquekey/db/brands";
import { emailOutbox } from "@marquekey/db/emails";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { productHosts } from "@marquekey/db/product-hosts";
import { prices, storePlans } from "@marquekey/db/store-pricing";
import { count, eq } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { STORE_MODE_HEADER } from "../infra/host-routing.ts";
import { BUYER_TOKEN, type Partner, resellerShops, type Vendor } from "../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type Request, useHarness } from "../infra/testing.ts";
import { sessionCookieName, storeSessionCookie } from "../store-accounts/store-accounts.session.ts";
import { deliver, orderRow, StripeWorld } from "../stripe-events/testing/stripe-events.fixtures.ts";
import { codeOf, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_resellers_store");
const lab = unlicensedLab(harness);
const { vendor, partner } = resellerShops(harness);
let stripe: FakeStripe;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(lab.reset);

function checkout(request: Request, setup: Vendor, shop: Partner, extra: Record<string, unknown> = {}) {
  const cookie = storeSessionCookie(
    harness.deps,
    { vendorId: setup.scope.vendorId, mode: "test" },
    `${BUYER_TOKEN}${shop.id}`,
  );
  return request(
    null,
    "POST",
    `http://${shop.host}/v1/store/${shop.slug}/checkout`,
    { storePlanId: shop.storePlanId, interval: "P1M", instances: 1, customerId: shop.customerId, ...extra },
    {
      headers: {
        origin: `http://${shop.host}`,
        [STORE_MODE_HEADER]: "test",
        cookie: `${sessionCookieName("test")}=${cookie}`,
        [CLIENT_IP_HEADER]: "198.51.100.7",
      },
    },
  );
}

function buyerCall(request: Request, setup: Vendor, shop: Partner, method: string, path: string) {
  const cookie = storeSessionCookie(
    harness.deps,
    { vendorId: setup.scope.vendorId, mode: "test" },
    `${BUYER_TOKEN}${shop.id}`,
  );
  return request(null, method, `http://${shop.host}${path}`, undefined, {
    headers: {
      origin: `http://${shop.host}`,
      [STORE_MODE_HEADER]: "test",
      cookie: `${sessionCookieName("test")}=${cookie}`,
      [CLIENT_IP_HEADER]: "198.51.100.7",
    },
  });
}

const rows = async (vendorId: string) => {
  const one = async (
    table:
      | typeof licenses
      | typeof orders
      | typeof brands
      | typeof plans
      | typeof prices
      | typeof storePlans
      | typeof productHosts,
  ) => (await harness.db.select({ n: count() }).from(table).where(eq(table.vendorId, vendorId)))[0]?.n ?? 0;
  return {
    licenses: await one(licenses),
    orders: await one(orders),
    brands: await one(brands),
    plans: await one(plans),
    prices: await one(prices),
    storePlans: await one(storePlans),
    hosts: await one(productHosts),
  };
};

test("new purchases in the store of a tenant reseller are closed before Stripe without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const locked = await lab.lock();
  const before = await rows(setup.scope.vendorId);
  const closed = await checkout(locked.app.request, setup, shop, { customerId: undefined });
  expect([closed.status, codeOf(closed)]).toEqual([409, "reseller_checkout_closed"]);
  expect(stripe.checkoutSessions).toHaveLength(0);
  expect(await rows(setup.scope.vendorId)).toEqual(before);
});

test("an existing license of a tenant reseller passes the checkout gate and its portal keeps offering changes without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const placed = await checkout(harness.request, setup, shop, { customerId: undefined, companyName: "Initech" });
  expect(placed.status, placed.text).toBe(200);
  const order = await orderRow(harness, (placed.json as { orderId: string }).orderId);
  const world = new StripeWorld(stripe, "unlren");
  const payment = await world.paySubscription(harness, order, harness.clock.now());
  const first = await deliver(harness, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "checkout.session.completed",
    object: payment.sessionId,
  });
  expect(first.status).toBe(200);
  const bought = await orderRow(harness, order.id);
  expect(bought.licenseId).not.toBeNull();
  const sessions = stripe.checkoutSessions.length;
  const locked = await lab.lock();
  const opened = await checkout(locked.app.request, setup, shop, {
    targetLicenseId: bought.licenseId,
    customerId: bought.customerId,
  });
  expect([opened.status, codeOf(opened)]).toEqual([409, "subscription_active"]);
  expect(stripe.checkoutSessions).toHaveLength(sessions);
  const options = await buyerCall(
    locked.app.request,
    setup,
    shop,
    "GET",
    `/v1/portal/licenses/${bought.licenseId}/change-options`,
  );
  expect(options.status, options.text).toBe(200);
});

test("a checkout paid before the license went away is issued anyway", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const placed = await checkout(harness.request, setup, shop, { customerId: undefined, companyName: "Initech" });
  expect(placed.status, placed.text).toBe(200);
  const order = await orderRow(harness, (placed.json as { orderId: string }).orderId);
  const world = new StripeWorld(stripe, "unlres");
  const payment = await world.paySubscription(harness, order, harness.clock.now());
  const locked = await lab.lock();
  const before = await rows(setup.scope.vendorId);
  const delivered = await deliver(
    { ...harness, request: locked.app.request, clock: harness.clock } as typeof harness,
    stripe,
    shop.connectionId,
    {
      id: world.id("evt"),
      type: "checkout.session.completed",
      object: payment.sessionId,
    },
  );
  expect(delivered.status).toBe(200);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "paid" });
  const after = await rows(setup.scope.vendorId);
  expect(after.licenses).toBe(before.licenses + 1);
});

test("the portal and the emails of a tenant reseller keep working without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const locked = await lab.lock();
  const portal = await buyerCall(locked.app.request, setup, shop, "GET", `/v1/portal/licenses/${shop.licenseId}`);
  expect(portal.status, portal.text).toBe(200);
  const sent =
    (await harness.db.select({ n: count() }).from(emailOutbox).where(eq(emailOutbox.vendorId, setup.scope.vendorId)))[0]
      ?.n ?? 0;
  const key = await buyerCall(
    locked.app.request,
    setup,
    shop,
    "POST",
    `/v1/portal/licenses/${shop.licenseId}/send-key`,
  );
  expect(key.status, key.text).toBeLessThan(300);
  const after =
    (await harness.db.select({ n: count() }).from(emailOutbox).where(eq(emailOutbox.vendorId, setup.scope.vendorId)))[0]
      ?.n ?? 0;
  expect(after).toBeGreaterThan(sent);
});

test("the writes of a reseller on its brand, domains, hosts, Stripe, prices and store plans answer 403 without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const locked = await lab.lock();
  const before = await rows(setup.scope.vendorId);
  const productId = setup.scope.productId;
  const writes: [string, string, unknown][] = [
    ["PATCH", `/v1/brands/${shop.brandId}`, { name: "Renamed" }],
    ["POST", `/v1/brands/${shop.brandId}/domains`, { host: "late.globex.test" }],
    ["POST", `/v1/products/${productId}/hosts`, { host: "late-host.globex.test" }],
    ["POST", "/v1/stripe/connections", { secretKey: `rk_test_Late00001${"x".repeat(24)}` }],
    ["POST", "/v1/prices", { productId, kind: "plan", planId: shop.planId, monthlyAmount: 100 }],
    ["POST", "/v1/store-plans", { productId, planId: shop.planId, nameLabels: { en: "Late" }, isPublished: true }],
  ];
  for (const [method, path, body] of writes) {
    const refused = await locked.app.request(shop.admin, method, path, body);
    expect([method, path, refused.status, codeOf(refused)]).toEqual([method, path, 403, "feature_not_licensed"]);
    expectNotLicensed(refused, "resellers.issuers");
  }
  expect(await rows(setup.scope.vendorId)).toEqual(before);
  expect((await locked.app.request(shop.admin, "GET", `/v1/brands/${shop.brandId}`)).status).toBe(200);
});

test("the writes of a reseller on its plans, customers, contacts, webhooks and API keys answer 403 without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const hook = await harness.request(shop.admin, "POST", "/v1/webhooks", {
    url: "https://93.184.216.34/reseller",
    events: ["license.created"],
  });
  expect(hook.status, hook.text).toBe(201);
  const hookId = (hook.json as { webhook: { id: string } }).webhook.id;
  const key = await harness.request(shop.admin, "POST", "/v1/api-keys", {
    name: "existing",
    scopes: ["customers:read"],
    productIds: [setup.scope.productId],
  });
  expect(key.status, key.text).toBe(201);
  const keyId = (key.json as { apiKey: { id: string } }).apiKey.id;
  const locked = await lab.lock();
  const before = await rows(setup.scope.vendorId);
  const productId = setup.scope.productId;
  const writes: [string, string, unknown][] = [
    ["POST", "/v1/plans", { productId, slug: "late-plan", name: "Late plan" }],
    ["PATCH", `/v1/plans/${shop.planId}`, { name: "Renamed plan" }],
    ["POST", `/v1/plans/${shop.planId}/archive`, undefined],
    ["POST", `/v1/plans/${shop.planId}/unarchive`, undefined],
    ["POST", "/v1/customers", { name: "Late customer" }],
    ["PATCH", `/v1/customers/${shop.customerId}`, { name: "Renamed customer" }],
    ["POST", `/v1/customers/${shop.customerId}/archive`, undefined],
    ["POST", `/v1/customers/${shop.customerId}/contacts`, { email: "late@partner.example" }],
    ["POST", "/v1/webhooks", { url: "https://93.184.216.34/late", events: ["license.created"] }],
    ["PATCH", `/v1/webhooks/${hookId}`, { events: ["license.updated"] }],
    ["POST", "/v1/api-keys", { name: "late", scopes: ["customers:read"], productIds: [productId] }],
  ];
  for (const [method, path, body] of writes) {
    const refused = await locked.app.request(shop.admin, method, path, body);
    expect([method, path, refused.status, codeOf(refused)]).toEqual([method, path, 403, "feature_not_licensed"]);
    expectNotLicensed(refused, "resellers.issuers");
  }
  expect(await rows(setup.scope.vendorId)).toEqual(before);
  expect((await locked.app.request(shop.admin, "GET", `/v1/plans/${shop.planId}`)).status).toBe(200);
  expect((await locked.app.request(shop.admin, "GET", `/v1/customers/${shop.customerId}`)).status).toBe(200);
  const rotated = await locked.app.request(shop.admin, "POST", `/v1/webhooks/${hookId}/rotate-secret`);
  expect(rotated.status, rotated.text).toBe(200);
  const removed = await locked.app.request(shop.admin, "DELETE", `/v1/webhooks/${hookId}`);
  expect(removed.status, removed.text).toBeLessThan(300);
  const revoked = await locked.app.request(shop.admin, "DELETE", `/v1/api-keys/${keyId}`);
  expect(revoked.status, revoked.text).toBeLessThan(300);
});

test("a reseller keeps operating its existing licenses without resellers.issuers", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const locked = await lab.lock();
  const rotated = await locked.app.request(shop.admin, "POST", `/v1/licenses/${shop.licenseId}/rotate-key`);
  expect(rotated.status, rotated.text).toBe(200);
  const suspended = await locked.app.request(shop.admin, "POST", `/v1/licenses/${shop.licenseId}/suspend`);
  expect(suspended.status, suspended.text).toBe(200);
  const resumed = await locked.app.request(shop.admin, "POST", `/v1/licenses/${shop.licenseId}/resume`);
  expect(resumed.status, resumed.text).toBe(200);
});
