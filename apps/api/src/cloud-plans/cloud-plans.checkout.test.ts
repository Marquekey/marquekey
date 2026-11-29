import { beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { customers } from "@marquekey/db/customers";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type TestResponse, useHarness } from "../infra/testing.ts";
import { offlineShop, portalCall } from "../portal/testing/portal.fixtures.ts";
import { runDueSyncs } from "../stripe-events/stripe-events.sync.ts";
import {
  type Buyer,
  deliver,
  newBuyer,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("cp_checkout");
const random = seededRandom("cloud-plans-checkout");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const world = () => new StripeWorld(stripe, `cpc${worlds++}x`);

async function completed(s: Shop, w: StripeWorld, sessionId: string) {
  const response = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: sessionId,
  });
  expect(response.status).toBe(200);
}

async function endedSubscription(s: Shop, who: Buyer) {
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 });
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await completed(s, w, paid.sessionId);
  await runDueSyncs(harness.deps);
  const subscription = stripe.subscriptions.get(paid.subscriptionId as string);
  if (subscription) {
    subscription.status = "canceled";
  }
  const ended = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "customer.subscription.deleted",
    object: paid.subscriptionId as string,
  });
  expect(ended.status).toBe(200);
  await runDueSyncs(harness.deps);
  return (await orderRow(harness, order.id)).licenseId as string;
}

async function perpetual(s: Shop, who: Buyer) {
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  const w = world();
  await completed(s, w, (await w.payOnce(harness, order)).sessionId);
  return (await orderRow(harness, order.id)).licenseId as string;
}

async function trialLicense(s: Shop, who: Buyer) {
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, who.customerId));
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!(customer && plan)) {
    throw new Error("the shop has no customer or plan");
  }
  const license = await makeLicense(s.ctx, { plan, customer, term: "trial", contractEndsAt: harness.clock.now() });
  return license.id;
}

async function priceSupport(s: Shop) {
  const listed = await harness.request(s.owner, "GET", `/v1/support-levels?productId=${s.productId}`);
  const levels = (listed.json as { data: { id: string; slug: string }[] }).data;
  const priority = levels.find((level) => level.slug === "priority");
  if (!priority) {
    throw new Error("no priority support level");
  }
  const patched = await harness.request(s.owner, "PATCH", `/v1/support-levels/${priority.id}`, {
    monthlyAmount: 15_000,
  });
  expect(patched.status).toBe(200);
}

async function paymentLink(s: Shop, who: Buyer, licenseId?: string) {
  const response = await harness.request({ ...s.owner, role: "sales" }, "POST", "/v1/payment-links", {
    customerId: who.customerId,
    contactEmail: who.email,
    planId: s.planId,
    term: "fixed",
    interval: "P1Y",
    amount: 120_000,
    ...(licenseId === undefined ? {} : { licenseId }),
  });
  expect(response.status).toBe(201);
  const token = /\/pay\/(mk_pay_[A-Za-z0-9_-]+)$/.exec((response.json as { url: string }).url)?.[1];
  if (!token) {
    throw new Error("the payment link has no token");
  }
  return token;
}

async function brakeShop() {
  const s = await offlineShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ paymentLinksEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  const addon = await harness.request(s.owner, "POST", "/v1/addons", {
    productId: s.productId,
    kind: "instances",
    unitOnce: 20_000,
    maxUnits: 5,
  });
  expect(addon.status).toBe(201);
  await priceSupport(s);
  const who = await newBuyer(harness, s, random);
  const renewable = await endedSubscription(s, who);
  const supported = await perpetual(s, who);
  const extended = await perpetual(s, who);
  const target = await trialLicense(s, who);
  const newLink = await paymentLink(s, who);
  const renewalLink = await paymentLink(s, who, await perpetual(s, who));
  return { s, who, renewable, supported, extended, target, newLink, renewalLink };
}

type BrakeShop = Awaited<ReturnType<typeof brakeShop>>;

function checkoutPaths(shop: BrakeShop): Record<string, () => Promise<TestResponse>> {
  const { s, who } = shop;
  const call = portalCall(harness, s, who);
  const store = (path: string, body?: unknown) =>
    harness.request(null, "POST", `http://${s.host}${path}`, body, {
      headers: { origin: `http://${s.host}`, cookie: who.cookie, "x-store-mode": "test" },
    });
  const newSale = { storePlanId: s.preset, interval: "P1M", instances: 1 };
  return {
    "store new license": () => store(`/v1/store/${s.slug}/checkout`, newSale),
    "store renewal": () => store(`/v1/store/${s.slug}/checkout`, { ...newSale, targetLicenseId: shop.target }),
    "payment link view": () =>
      harness.request(null, "GET", `http://${s.host}/v1/store/pay/${shop.newLink}`, undefined, {
        headers: { "x-store-mode": "test" },
      }),
    "payment link new license": () => store(`/v1/store/pay/${shop.newLink}`),
    "payment link renewal": () => store(`/v1/store/pay/${shop.renewalLink}`),
    "portal renewal": () => call("POST", `/v1/portal/licenses/${shop.renewable}/renew`),
    "portal support": () => call("POST", `/v1/portal/licenses/${shop.supported}/support`, { supportLevel: "priority" }),
    "portal extension": () => call("POST", `/v1/portal/licenses/${shop.extended}/extension`, { instances: 3 }),
  };
}

async function orderCount(vendorId: string) {
  return (await harness.db.select({ id: orders.id }).from(orders).where(eq(orders.vendorId, vendorId))).length;
}

async function setProfile(value: string) {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

const STATES = {
  suspended: {
    expected: () => [403, "vendor_suspended"],
    enter: async (vendorId: string) => {
      await setProfile("cloud");
      await harness.db.insert(vendorSuspensions).values({ vendorId, reason: "abuse", note: "brake" });
    },
    leave: async (vendorId: string) => {
      await harness.db.delete(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId));
      await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
    },
  },
  deleting: {
    expected: (path: string) =>
      path.startsWith("store") || path.startsWith("portal") ? [404, "not_found"] : [409, "checkout_unavailable"],
    enter: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "deleting", deletionRequestedAt: harness.clock.now() })
        .where(eq(vendors.id, vendorId));
    },
    leave: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "active", deletionRequestedAt: null })
        .where(eq(vendors.id, vendorId));
    },
  },
  moving: {
    expected: () => [409, "checkout_unavailable"],
    enter: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "moving", movedToUrl: "https://licenses.example.test" })
        .where(eq(vendors.id, vendorId));
    },
    leave: async (vendorId: string) => {
      await harness.db.update(vendors).set({ status: "active", movedToUrl: null }).where(eq(vendors.id, vendorId));
    },
  },
} as const;

test("every checkout, new license or renewal, from the store, a payment link or the portal, stops with the vendor suspended, deleting or moving", async () => {
  const shop = await brakeShop();
  const paths = checkoutPaths(shop);
  for (const [state, rule] of Object.entries(STATES)) {
    await rule.enter(shop.s.vendorId);
    const orderedBefore = await orderCount(shop.s.vendorId);
    const sessionsBefore = stripe.checkoutSessions.length;
    for (const [path, run] of Object.entries(paths)) {
      const response = await run();
      const answer = [response.status, (response.json as { code?: string }).code];
      expect({ state, path, answer }).toEqual({ state, path, answer: rule.expected(path) });
    }
    expect({ state, orders: await orderCount(shop.s.vendorId), sessions: stripe.checkoutSessions.length }).toEqual({
      state,
      orders: orderedBefore,
      sessions: sessionsBefore,
    });
    await rule.leave(shop.s.vendorId);
  }
  for (const [path, run] of Object.entries(paths)) {
    const response = await run();
    expect({ path, status: response.status, code: (response.json as { code?: string }).code }).toEqual({
      path,
      status: 200,
      code: undefined,
    });
  }
});

test("every Checkout Session of a vendor store opens through the paths the brake matrix covers", () => {
  const root = join(import.meta.dir, "..");
  const callers = (pattern: RegExp) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => pattern.test(readFileSync(path, "utf8")))
      .map((path) => path.slice(root.length + 1))
      .filter((path) => !path.startsWith("infra/") && !path.startsWith("cloud-billing/"))
      .sort();
  expect(callers(/\.createCheckoutSession\(/)).toEqual([
    "orders/orders.checkout.ts",
    "payment-links/payment-links.pay.ts",
  ]);
  expect(callers(/\bopenSession\(/)).toEqual(["orders/orders.checkout.ts", "portal/portal.billing.ts"]);
});
