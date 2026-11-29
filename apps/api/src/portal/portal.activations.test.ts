import { beforeEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { productFeatures } from "@marquekey/db/catalog";
import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { planStoreTerms } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { type LicenseRow, makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement, type PlanRow } from "@marquekey/db/testing/plans.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { createApp } from "../app.ts";
import type { Deps } from "../infra/context.ts";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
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
import { offlineShop } from "./testing/portal.fixtures.ts";

const harness = useHarness("portal_activations");
const random = seededRandom("portal_activations");
let stripe: FakeStripe;
let worlds = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

const MANAGEMENT = ["rotate-key", "send-key", "renew"] as const;

function call(s: Shop, who: Pick<Buyer, "cookie">, method: string, path: string, body?: unknown) {
  return harness.request(null, method, `http://${s.host}${path}`, body, {
    headers: { origin: `http://${s.host}`, cookie: who.cookie },
  });
}

async function licenseRow(id: string) {
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, id));
  if (!row) {
    throw new Error(`no license ${id}`);
  }
  return row;
}

async function customerOf(id: string) {
  const [row] = await harness.db.select().from(customers).where(eq(customers.id, id));
  if (!row) {
    throw new Error(`no customer ${id}`);
  }
  return row;
}

async function planRow(id: string): Promise<PlanRow> {
  const [row] = await harness.db.select().from(plans).where(eq(plans.id, id));
  if (!row) {
    throw new Error(`no plan ${id}`);
  }
  return row;
}

async function salesLicense(s: Shop, who: Buyer) {
  const customer = await customerOf(who.customerId);
  return makeLicense(s.ctx, {
    plan: await planRow(s.planId),
    customer,
    term: "fixed",
    contractEndsAt: addDays(harness.clock.now(), 365),
  });
}

async function subscribed(s: Shop, who: Buyer) {
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 2 });
  const w = new StripeWorld(stripe, `pa${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(delivered.status).toBe(200);
  await runDueSyncs(harness.deps);
  return { w, paid, licenseId: (await orderRow(harness, order.id)).licenseId as string };
}

test("a viewer reads licenses and activations but cannot rotate, deactivate, download or renew", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const license = await salesLicense(s, who);
  const activation = await makeActivation(s.ctx, { license, documentExpiresAt: addDays(harness.clock.now(), 5) });
  const viewer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer: await customerOf(who.customerId), email: viewer.email, portalRole: "viewer" });
  const seen = await call(s, viewer, "GET", `/v1/portal/licenses/${license.id}`);
  expect(seen.json).toMatchObject({ id: license.id, isManager: false, channel: "sales" });
  const listed = await call(s, viewer, "GET", `/v1/portal/licenses/${license.id}/activations`);
  expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([activation.id]);
  for (const action of MANAGEMENT) {
    const refused = await call(s, viewer, "POST", `/v1/portal/licenses/${license.id}/${action}`);
    expect([action, refused.status, refused.json]).toEqual([
      action,
      403,
      expect.objectContaining({ code: "portal_forbidden" }),
    ]);
  }
  for (const action of ["deactivate", "bundle"]) {
    const refused = await call(s, viewer, "POST", `/v1/portal/activations/${activation.id}/${action}`);
    expect([action, refused.status, refused.json]).toEqual([
      action,
      403,
      expect.objectContaining({ code: "portal_forbidden" }),
    ]);
  }
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, license.id));
  expect(row?.status).toBe("active");
  expect((await eventsOf(harness, s.vendorId, "activation.deactivated")).length).toBe(0);
});

test("a manager deactivates a lost instance, which keeps its place only while the plan holds it", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const license = await salesLicense(s, who);
  const expires = addDays(harness.clock.now(), 5);
  const kept = await makeActivation(s.ctx, { license, documentExpiresAt: expires });
  const deactivated = await call(s, who, "POST", `/v1/portal/activations/${kept.id}/deactivate`);
  expect(deactivated.status).toBe(200);
  expect(deactivated.json).toMatchObject({ id: kept.id, status: "deactivated", holdsPlace: true });
  const [event] = await eventsOf(harness, s.vendorId, "activation.deactivated");
  expect(event).toMatchObject({ actorType: "store_customer", actorId: who.id, data: { via: "lost" } });
  const again = await call(s, who, "POST", `/v1/portal/activations/${kept.id}/deactivate`);
  expect(again.json).toMatchObject({ status: "deactivated" });
  expect((await eventsOf(harness, s.vendorId, "activation.deactivated")).length).toBe(1);
  await harness.db.update(plans).set({ holdsPlaceUntilExpiry: false }).where(eq(plans.id, s.planId));
  const freed = await makeActivation(s.ctx, { license, documentExpiresAt: expires });
  const released = await call(s, who, "POST", `/v1/portal/activations/${freed.id}/deactivate`);
  expect(released.json).toMatchObject({ status: "deactivated", holdsPlace: false });
  const listed = await call(s, who, "GET", `/v1/portal/licenses/${license.id}/activations`);
  expect((listed.json as { data: { holdsPlace: boolean }[] }).data.map((row) => row.holdsPlace)).toEqual([
    false,
    false,
  ]);
});

test("the detail shows features with labels, limits and usage, and hides usage when the vendor turns it off", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  await harness.db
    .update(productFeatures)
    .set({ labels: { en: "Reports" } })
    .where(and(eq(productFeatures.productId, s.productId), eq(productFeatures.key, "reports")));
  const plan = await planRow(s.planId);
  await makePlanEntitlement(s.ctx, { plan, kind: "limit", key: "seats", value: 10 });
  const license = await salesLicense(s, who);
  const activation = await makeActivation(s.ctx, { license });
  await makeUsageReport(s.ctx, {
    activationId: activation.id,
    usage: { seats: 4 },
    reportedAt: addDays(harness.clock.now(), -1),
  });
  const detail = await call(s, who, "GET", `/v1/portal/licenses/${license.id}`);
  expect(detail.json).toMatchObject({
    features: [{ code: "reports", label: "Reports" }],
    limits: [{ code: "seats", label: "seats", max: 10 }],
    usage: { current: { seats: 4 }, maxObserved: { seats: 4 } },
  });
  const listed = await call(s, who, "GET", `/v1/portal/licenses/${license.id}/activations`);
  expect((listed.json as { data: unknown[] }).data[0]).toMatchObject({ usage: { seats: 4 } });
  await makeVendorSetting(s.ctx, { key: "portal.showUsage", value: false });
  expect((await call(s, who, "GET", `/v1/portal/licenses/${license.id}`)).json).toMatchObject({ usage: null });
  const hidden = await call(s, who, "GET", `/v1/portal/licenses/${license.id}/activations`);
  expect((hidden.json as { data: unknown[] }).data[0]).toMatchObject({ usage: null, usageReportedAt: null });
});

test("the bundle of an activation downloads for a manager, and a store plan without offline refuses it", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const license = await salesLicense(s, who);
  const activation = await makeActivation(s.ctx, { license });
  const downloaded = await call(s, who, "POST", `/v1/portal/activations/${activation.id}/bundle`);
  expect(downloaded.status).toBe(200);
  expect(downloaded.headers.get("content-disposition")).toBe(`attachment; filename="${activation.id}.mkb"`);
  const { licenseId } = await subscribed(s, who);
  const [stored] = await harness.db
    .select()
    .from(planStoreTerms)
    .where(eq(planStoreTerms.planId, (await licenseRow(licenseId)).planId));
  expect(stored?.allowsOffline ?? false).toBe(false);
  const storeActivation = await makeActivation(s.ctx, { license: (await licenseRow(licenseId)) as LicenseRow });
  const refused = await call(s, who, "POST", `/v1/portal/activations/${storeActivation.id}/bundle`);
  expect(refused.json).toMatchObject({ code: "offline_not_included" });
  await call(s, who, "POST", `/v1/portal/activations/${activation.id}/deactivate`);
  expect((await call(s, who, "POST", `/v1/portal/activations/${activation.id}/bundle`)).json).toMatchObject({
    code: "no_bundle",
  });
});

test("a contact sees nothing of another customer, product, mode or vendor", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const other = await newBuyer(harness, s, random);
  const own = await salesLicense(s, who);
  const foreign = await salesLicense(s, other);
  const foreignActivation = await makeActivation(s.ctx, { license: foreign });
  const customer = await customerOf(who.customerId);
  const second = await storeProduct(harness, s.vendorId, { portalEnabled: true });
  const otherProduct = fixtureContextOf(harness, "portal_product", {
    vendorId: s.vendorId,
    productId: second.productId,
    mode: "test",
  });
  const productLicense = await makeLicense(otherProduct, { plan: await planRow(second.planId), customer });
  const productActivation = await makeActivation(otherProduct, { license: productLicense });
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "live")));
  const live = fixtureContextOf(harness, "portal_live", { vendorId: s.vendorId, productId: s.productId, mode: "live" });
  const liveCustomer = await makeCustomer(live, {});
  await makeContact(live, { customer: liveCustomer, email: who.email, portalRole: "manager" });
  const liveLicense = await makeLicense(live, { plan: await makePlan(live, {}), customer: liveCustomer });
  const liveActivation = await makeActivation(live, { license: liveLicense });
  const elsewhere = await offlineShop(harness, random);
  const stranger = await newBuyer(harness, elsewhere, random);
  const vendorLicense = await salesLicense(elsewhere, stranger);
  const vendorActivation = await makeActivation(elsewhere.ctx, { license: vendorLicense });
  const listed = await call(s, who, "GET", "/v1/portal/licenses");
  expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([own.id]);
  const missing = { status: 404, code: "not_found" };
  for (const licenseId of [
    foreign.id,
    productLicense.id,
    liveLicense.id,
    vendorLicense.id,
    "lic_01J0000000000000000000000",
  ]) {
    for (const [method, path] of [
      ["GET", `/v1/portal/licenses/${licenseId}`],
      ["GET", `/v1/portal/licenses/${licenseId}/activations`],
      ["POST", `/v1/portal/licenses/${licenseId}/rotate-key`],
      ["POST", `/v1/portal/licenses/${licenseId}/renew`],
    ] as const) {
      const response = await call(s, who, method, path);
      expect([path, response.status, (response.json as { code: string }).code]).toEqual([
        path,
        missing.status,
        missing.code,
      ]);
    }
  }
  const activationIds = [foreignActivation.id, productActivation.id, liveActivation.id, vendorActivation.id];
  for (const activationId of [...activationIds, "act_01J0000000000000000000000"]) {
    for (const action of ["deactivate", "bundle"]) {
      const response = await call(s, who, "POST", `/v1/portal/activations/${activationId}/${action}`);
      expect([action, response.json]).toEqual([
        action,
        expect.objectContaining({ code: "not_found", message: "activation not found" }),
      ]);
    }
  }
  expect((await eventsOf(harness, s.vendorId, "activation.deactivated")).length).toBe(0);
});

test("renew opens a checkout over the same license once its subscription ended, and payment renews it", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { w, paid, licenseId } = await subscribed(s, who);
  expect((await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/renew`)).json).toMatchObject({
    code: "subscription_active",
  });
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
  const renewed = await call(s, who, "POST", `/v1/portal/licenses/${licenseId}/renew`);
  expect(renewed.status).toBe(200);
  const order = await orderRow(harness, (renewed.json as { orderId: string }).orderId);
  expect(order).toMatchObject({ kind: "subscription", licenseId, customerId: who.customerId, amount: 9800 });
  expect(order.terms).toMatchObject({ request: { targetLicenseId: licenseId, instances: 2, interval: "P1M" } });
  const again = new StripeWorld(stripe, `pa${worlds++}x`);
  const repaid = await again.paySubscription(harness, order, harness.clock.now());
  const completed = await deliver(harness, stripe, s.connectionId, {
    id: again.id("evt"),
    type: "checkout.session.completed",
    object: repaid.sessionId,
  });
  expect(completed.status).toBe(200);
  expect((await orderRow(harness, order.id)).status).toBe("paid");
  const live = await harness.db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.licenseId, licenseId), eq(subscriptions.status, "active")));
  expect(live.map((row) => row.stripeSubscriptionId)).toEqual([repaid.subscriptionId]);
  const sales = await salesLicense(s, who);
  expect((await call(s, who, "POST", `/v1/portal/licenses/${sales.id}/renew`)).json).toMatchObject({
    code: "invalid_transition",
  });
});

test("no portal response carries the license key, in the OpenAPI document or in real answers", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { licenseId } = await subscribed(s, who);
  const activation = await makeActivation(s.ctx, { license: (await licenseRow(licenseId)) as LicenseRow });
  const answers = [];
  for (const [method, path] of [
    ["GET", "/v1/portal/licenses"],
    ["GET", `/v1/portal/licenses/${licenseId}`],
    ["GET", `/v1/portal/licenses/${licenseId}/activations`],
    ["POST", `/v1/portal/licenses/${licenseId}/send-key`],
    ["POST", `/v1/portal/licenses/${licenseId}/rotate-key`],
    ["GET", "/v1/portal/licenses"],
    ["GET", `/v1/portal/licenses/${licenseId}`],
    ["POST", `/v1/portal/activations/${activation.id}/deactivate`],
  ] as const) {
    const response = await call(s, who, method, path);
    expect([path, response.status]).toEqual([path, 200]);
    answers.push(response.text);
  }
  expect(answers.filter((answer) => /mk_lic_(test|live)_[A-Za-z0-9_-]{5,}/.test(answer))).toEqual([]);
  expect(answers.some((answer) => /mk_lic_test_[A-Za-z0-9_-]{4}"/.test(answer))).toBe(true);
  const app = createApp({ config: harness.deps.config } as unknown as Deps);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Marquekey", version: "0" } });
  const schemas = (doc.components?.schemas ?? {}) as Record<string, unknown>;
  const names = new Set<string>();
  const walk = (node: unknown, seen: Set<string>) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, seen);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    const record = node as Record<string, unknown>;
    const ref = typeof record.$ref === "string" ? record.$ref.split("/").at(-1) : undefined;
    if (ref !== undefined && !seen.has(ref)) {
      walk(schemas[ref], new Set([...seen, ref]));
    }
    for (const name of Object.keys((record.properties ?? {}) as Record<string, unknown>)) {
      names.add(name);
    }
    for (const value of Object.values(record)) {
      walk(value, seen);
    }
  };
  const portalPaths = Object.entries(doc.paths ?? {}).filter(([path]) => path.startsWith("/v1/portal/"));
  expect(portalPaths.length).toBeGreaterThanOrEqual(14);
  for (const [, item] of portalPaths) {
    for (const operation of Object.values(item as Record<string, { responses?: unknown }>)) {
      walk(operation.responses, new Set());
    }
  }
  expect([...names].filter((name) => /secret|token|^key$|licen[cs]ekey|keyhash/i.test(name))).toEqual([]);
  expect(names.has("keyPrefix")).toBe(true);
});

test("with the store on and the portal off, only the store management answers; portal actions are portal_disabled", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const license = await salesLicense(s, who);
  const activation = await makeActivation(s.ctx, { license, documentExpiresAt: addDays(harness.clock.now(), 5) });
  await harness.db.update(storeSettings).set({ portalEnabled: false }).where(eq(storeSettings.productId, s.productId));
  for (const [method, path] of [
    ["GET", "/v1/portal/licenses"],
    ["GET", `/v1/portal/licenses/${license.id}`],
    ["POST", `/v1/portal/licenses/${license.id}/send-key`],
  ] as const) {
    const response = await call(s, who, method, path);
    expect([path, response.status]).toEqual([path, 200]);
  }
  for (const [method, path] of [
    ["GET", `/v1/portal/licenses/${license.id}/activations`],
    ["POST", `/v1/portal/licenses/${license.id}/rotate-key`],
    ["POST", `/v1/portal/licenses/${license.id}/activation-links`],
    ["POST", `/v1/portal/activations/${activation.id}/deactivate`],
    ["POST", `/v1/portal/activations/${activation.id}/bundle`],
  ] as const) {
    const response = await call(s, who, method, path);
    expect([path, response.status, (response.json as { code: string }).code]).toEqual([path, 404, "portal_disabled"]);
  }
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: true, portalOfflineEnabled: false })
    .where(eq(storeSettings.productId, s.productId));
  const bundle = await call(s, who, "POST", `/v1/portal/activations/${activation.id}/bundle`);
  expect([bundle.status, (bundle.json as { code: string }).code]).toEqual([404, "portal_disabled"]);
  expect((await call(s, who, "GET", `/v1/portal/licenses/${license.id}/activations`)).status).toBe(200);
  expect((await harness.db.select().from(activations).where(eq(activations.id, activation.id)))[0]?.status).toBe(
    "active",
  );
});
