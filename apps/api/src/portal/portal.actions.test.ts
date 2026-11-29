import { beforeAll, beforeEach, expect, test } from "bun:test";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { instanceSettings } from "@marquekey/db/settings";
import { storePlans } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import type { CustomerRow } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeSupportLevel } from "@marquekey/db/testing/store-pricing.factory";
import type { StoreCustomerRow } from "@marquekey/db/testing/store-users.factory";
import { makeTrial } from "@marquekey/db/testing/trials.factory";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { STORE_MODE_HEADER } from "../infra/host-routing.ts";
import { BUYER_TOKEN, reachVendorSmtp, resellerShops } from "../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { sessionCookieName, storeSessionCookie } from "../store-accounts/store-accounts.session.ts";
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
import { keyedLicense, offlineShop, portalCall } from "./testing/portal.fixtures.ts";

const harness = useHarness("portal_actions");
const random = seededRandom("portal_actions");
const { vendor, partner } = resellerShops(harness);
let stripe: FakeStripe;
let worlds = 0;

beforeAll(() => reachVendorSmtp(harness));
beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

type Flags = Record<string, boolean>;

async function flagsOf(s: Shop, who: Pick<Buyer, "cookie">, licenseId: string): Promise<Flags> {
  const response = await portalCall(harness, s, who)("GET", `/v1/portal/licenses/${licenseId}`);
  expect(response.status).toBe(200);
  return response.json as Flags;
}

async function delivered(s: Shop, w: StripeWorld, type: string, object: string) {
  const response = await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type, object });
  expect(response.status).toBe(200);
}

async function endedSubscription(s: Shop, who: Buyer) {
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 });
  const w = new StripeWorld(stripe, `pac${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await delivered(s, w, "checkout.session.completed", paid.sessionId);
  await runDueSyncs(harness.deps);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  const live = await flagsOf(s, who, licenseId);
  const subscription = stripe.subscriptions.get(paid.subscriptionId as string);
  if (subscription) {
    subscription.status = "canceled";
  }
  await delivered(s, w, "customer.subscription.deleted", paid.subscriptionId as string);
  await runDueSyncs(harness.deps);
  return { licenseId, live };
}

test("a reseller's license offers no paid support or extension and its change options keep the base level", async () => {
  const setup = await vendor();
  const globex = await partner(setup);
  await makeSupportLevel(setup.ctx, { key: "community", rank: 0 });
  await makeSupportLevel(setup.ctx, { key: "gold", rank: 1, monthlyAmount: 4900 });
  await harness.db
    .update(licenseCommercial)
    .set({ channel: "store", storePlanId: globex.storePlanId })
    .where(eq(licenseCommercial.licenseId, globex.licenseId));
  const cookie = storeSessionCookie(
    harness.deps,
    { vendorId: setup.scope.vendorId, mode: "test" },
    `${BUYER_TOKEN}${globex.id}`,
  );
  const call = (method: string, path: string, body?: unknown) =>
    harness.request(null, method, `http://${globex.host}${path}`, body, {
      headers: {
        origin: `http://${globex.host}`,
        [STORE_MODE_HEADER]: "test",
        cookie: `${sessionCookieName("test")}=${cookie}`,
      },
    });
  const license = await call("GET", `/v1/portal/licenses/${globex.licenseId}`);
  expect(license.json).toMatchObject({ term: "perpetual", canAddSupport: false, canExtend: false });
  const options = await call("GET", `/v1/portal/licenses/${globex.licenseId}/change-options`);
  expect((options.json as { supportLevels: { slug: string }[] }).supportLevels.map((row) => row.slug)).toEqual([
    "community",
  ]);
  const support = await call("POST", `/v1/portal/licenses/${globex.licenseId}/support`, { supportLevel: "gold" });
  expect(support.json).toMatchObject({ code: "invalid_addon" });
});

test("Renew and Upgrade follow the checkout: a live subscription or a retired plan turns Renew off", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId, live } = await endedSubscription(s, who);
  expect(live).toMatchObject({ canRenew: false, canUpgrade: false });
  expect(await flagsOf(s, who, licenseId)).toMatchObject({ canRenew: true, canUpgrade: true });
  const [current] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  const replacement = await makePlan(s.ctx, { slug: "replacement", maxActivations: current?.maxActivations ?? 1 });
  await harness.db.update(storePlans).set({ planId: replacement.id }).where(eq(storePlans.id, s.preset));
  expect(await flagsOf(s, who, licenseId)).toMatchObject({ canRenew: false, canUpgrade: false });
  const renewed = await portalCall(harness, s, who)("POST", `/v1/portal/licenses/${licenseId}/renew`);
  expect(renewed.json).toMatchObject({ code: "invalid_terms" });
});

test("a perpetual or a suspended license is not offered Upgrade, and checkout off hides every purchase", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await endedSubscription(s, who);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
  const w = new StripeWorld(stripe, `pac${worlds++}x`);
  const paid = await w.payOnce(harness, order);
  await delivered(s, w, "checkout.session.completed", paid.sessionId);
  const perpetualId = (await orderRow(harness, order.id)).licenseId as string;
  expect(await flagsOf(s, who, perpetualId)).toMatchObject({ canUpgrade: false, canAddSupport: true });
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, licenseId));
  expect(await flagsOf(s, who, licenseId)).toMatchObject({ canRenew: false, canUpgrade: false });
  await harness.db.update(licenses).set({ status: "active", suspensionReason: null }).where(eq(licenses.id, licenseId));
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: false })
    .where(eq(storeSettings.productId, s.productId));
  expect(await flagsOf(s, who, licenseId)).toMatchObject({ canRenew: false, canUpgrade: false });
  expect(await flagsOf(s, who, perpetualId)).toMatchObject({ canAddSupport: false, canExtend: false });
});

test("a license that no longer serves keeps the offline deactivation but no link, activation or bundle", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license } = await keyedLicense(harness, s, who);
  const activation = await makeActivation(s.ctx, { license, isOffline: true });
  const call = portalCall(harness, s, who);
  expect(await flagsOf(s, who, license.id)).toMatchObject({
    canCreateActivationLink: true,
    canUploadOffline: true,
    canActivateOffline: true,
    canDeactivateOffline: true,
    canDownloadBundle: true,
  });
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, license.id));
  const suspended = {
    canCreateActivationLink: false,
    canUploadOffline: true,
    canActivateOffline: false,
    canDeactivateOffline: true,
    canDownloadBundle: false,
  };
  expect(await flagsOf(s, who, license.id)).toMatchObject(suspended);
  expect((await call("POST", `/v1/portal/licenses/${license.id}/activation-links`)).json).toMatchObject({
    code: "license_suspended",
  });
  expect((await call("POST", `/v1/portal/activations/${activation.id}/bundle`)).json).toMatchObject({
    code: "no_bundle",
  });
  await harness.db
    .update(licenses)
    .set({ status: "active", suspensionReason: null, contractEndsAt: addDays(harness.clock.now(), -1) })
    .where(eq(licenses.id, license.id));
  expect(await flagsOf(s, who, license.id)).toMatchObject(suspended);
});

test("a trial started from the product is never offered activation without network in the portal", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license } = await keyedLicense(harness, s, who);
  await harness.db.update(licenses).set({ term: "trial" }).where(eq(licenses.id, license.id));
  await harness.db
    .update(licenseCommercial)
    .set({ channel: "trial" })
    .where(eq(licenseCommercial.licenseId, license.id));
  await makeTrial(s.ctx, {
    license,
    customer: { id: who.customerId } as CustomerRow,
    storeCustomer: { id: who.id } as StoreCustomerRow,
    source: "instance",
    instanceJkt: "jkt-of-instance",
    instancePublicKey: "public-key-of-instance",
    nonceHash: "a".repeat(64),
  });
  expect(await flagsOf(s, who, license.id)).toMatchObject({
    canUploadOffline: false,
    canActivateOffline: false,
    canDeactivateOffline: false,
    canCreateActivationLink: true,
  });
});

test("the invoice list and the billing portal are rate limited per customer before calling Stripe", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 });
  const w = new StripeWorld(stripe, `pac${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await delivered(s, w, "checkout.session.completed", paid.sessionId);
  await runDueSyncs(harness.deps);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  let listed = 0;
  let opened = 0;
  const original = stripe.client.bind(stripe);
  stripe.client = (auth) => {
    const client = original(auth);
    const list = client.listCustomerInvoices.bind(client);
    const open = client.createBillingPortalSession.bind(client);
    client.listCustomerInvoices = (customer, limit) => {
      listed += 1;
      return list(customer, limit);
    };
    client.createBillingPortalSession = (params) => {
      opened += 1;
      return open(params);
    };
    return client;
  };
  const call = portalCall(harness, s, who);
  await harness.db.insert(instanceSettings).values([
    { key: "portal.invoiceListsPerCustomerPerHour", value: 3 },
    { key: "portal.changesPerCustomerPerHour", value: 2 },
  ]);
  try {
    const lists = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      lists.push((await call("GET", "/v1/portal/invoices")).status);
    }
    expect(lists).toEqual([200, 200, 200, 429]);
    expect(listed).toBe(3);
    const portals = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      portals.push((await call("POST", `/v1/portal/licenses/${licenseId}/billing-portal`)).status);
    }
    expect(portals).toEqual([200, 200, 429]);
    expect(opened).toBe(2);
  } finally {
    await harness.db.delete(instanceSettings);
  }
});
