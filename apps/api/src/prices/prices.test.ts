import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { prices } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { and, eq } from "drizzle-orm";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { StoreIntervalsSchema } from "./prices.intervals.ts";
import { assertCurrencyChangeable } from "./prices.service.ts";
import { ownerOf, storeProduct } from "./testing/store-pricing.fixtures.ts";

const harness = useHarness("prices");
const vendorId = fixtureId(seededRandom("prices"), "ven_");

interface PriceBody {
  id: string;
  kind: string;
  planId: string | null;
  featureKey: string | null;
  monthlyAmount: number;
  onceAmount: number | null;
  archivedAt: string | null;
}

test("a plan price is created, read, listed, updated and archived", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const created = await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "plan",
    planId,
    monthlyAmount: 4900,
    onceAmount: 99_000,
  });
  expect(created.status).toBe(201);
  const price = created.json as PriceBody;
  expect(price).toMatchObject({ kind: "plan", planId, featureKey: null, monthlyAmount: 4900, onceAmount: 99_000 });
  expect((await harness.request(owner, "GET", `/v1/prices/${price.id}`)).json).toMatchObject({ id: price.id });
  const listed = await harness.request(owner, "GET", `/v1/prices?productId=${productId}&kind=plan`);
  expect((listed.json as { data: PriceBody[] }).data.map((item) => item.id)).toEqual([price.id]);
  const updated = await harness.request(owner, "PATCH", `/v1/prices/${price.id}`, {
    monthlyAmount: 5900,
    onceAmount: null,
  });
  expect(updated.json).toMatchObject({ monthlyAmount: 5900, onceAmount: null });
  const archived = await harness.request(owner, "POST", `/v1/prices/${price.id}/archive`);
  expect((archived.json as PriceBody).archivedAt).not.toBeNull();
  expect((await harness.request(owner, "GET", `/v1/prices?productId=${productId}`)).json).toMatchObject({ data: [] });
  const restored = await harness.request(owner, "POST", `/v1/prices/${price.id}/unarchive`);
  expect((restored.json as PriceBody).archivedAt).toBeNull();
  const audited = await harness.db.select().from(events).where(eq(events.vendorId, vendorId));
  expect(audited.map((event) => event.action)).toEqual(expect.arrayContaining(["price.created", "price.archived"]));
});

test("a plan has one live price, the custom plan is never sold and a model needs its own key", async () => {
  const { owner, productId, planId, customPlanId } = await storeProduct(harness, vendorId);
  const body = { productId, kind: "plan", planId, monthlyAmount: 1000 };
  expect((await harness.request(owner, "POST", "/v1/prices", body)).status).toBe(201);
  const again = await harness.request(owner, "POST", "/v1/prices", body);
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "price_exists" });
  const custom = await harness.request(owner, "POST", "/v1/prices", { ...body, planId: customPlanId });
  expect(custom.status).toBe(422);
  expect(custom.json).toMatchObject({ code: "not_sold_in_store" });
  const mixed = await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "plan",
    featureKey: "reports",
    monthlyAmount: 1,
  });
  expect(mixed.status).toBe(400);
  const perpetualFeature = await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "feature",
    featureKey: "reports",
    monthlyAmount: 1,
    onceAmount: 5,
  });
  expect(perpetualFeature.status).toBe(400);
});

test("a plan that is not sellable or is archived takes no price", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const hidden = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: "internal",
    name: "Internal",
    sellable: false,
  });
  const hiddenId = (hidden.json as { id: string }).id;
  const refused = await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "plan",
    planId: hiddenId,
    monthlyAmount: 1,
  });
  expect(refused.json).toMatchObject({ code: "not_sold_in_store" });
  await harness.request(owner, "PATCH", `/v1/plans/${hiddenId}`, { sellable: true });
  await harness.request(owner, "POST", `/v1/plans/${hiddenId}/archive`);
  const archived = await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "plan",
    planId: hiddenId,
    monthlyAmount: 1,
  });
  expect(archived.json).toMatchObject({ code: "plan_archived" });
});

test("a feature price needs a sellable feature of the catalog", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId, { pricingModels: ["calculator"] });
  const price = (featureKey: string) =>
    harness.request(owner, "POST", "/v1/prices", { productId, kind: "feature", featureKey, monthlyAmount: 1000 });
  expect((await price("reports")).status).toBe(201);
  expect((await price("beta")).json).toMatchObject({ code: "not_sold_in_store" });
  expect((await price("missing")).json).toMatchObject({ code: "not_sold_in_store" });
});

test("the calculator keeps the sum of the offered features at or above the all-features price", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId, {
    pricingModels: ["plans", "calculator"],
    allFeaturesMonthly: 5000,
  });
  const create = (featureKey: string, monthlyAmount: number) =>
    harness.request(owner, "POST", "/v1/prices", { productId, kind: "feature", featureKey, monthlyAmount });
  const low = await create("reports", 3000);
  expect(low.status).toBe(422);
  expect(low.json).toMatchObject({ code: "invalid_store_prices", sum: 3000, allFeaturesMonthly: 5000 });
  expect((await create("reports", 5000)).status).toBe(201);
});

test("calculator rules apply on update and archive once the sum is covered", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId, { pricingModels: ["calculator"] });
  const reports = (
    await harness.request(owner, "POST", "/v1/prices", {
      productId,
      kind: "feature",
      featureKey: "reports",
      monthlyAmount: 3000,
    })
  ).json as PriceBody;
  const audit = (
    await harness.request(owner, "POST", "/v1/prices", {
      productId,
      kind: "feature",
      featureKey: "audit",
      monthlyAmount: 2000,
    })
  ).json as PriceBody;
  await harness.db
    .update(storeSettings)
    .set({ allFeaturesMonthly: 5000 })
    .where(and(eq(storeSettings.vendorId, vendorId), eq(storeSettings.productId, productId)));
  const lowered = await harness.request(owner, "PATCH", `/v1/prices/${reports.id}`, { monthlyAmount: 2000 });
  expect(lowered.status).toBe(422);
  expect(lowered.json).toMatchObject({ code: "invalid_store_prices", sum: 4000 });
  const archived = await harness.request(owner, "POST", `/v1/prices/${audit.id}/archive`);
  expect(archived.json).toMatchObject({ code: "invalid_store_prices" });
  const raised = await harness.request(owner, "PATCH", `/v1/prices/${reports.id}`, { monthlyAmount: 4000 });
  expect(raised.status).toBe(200);
  const stored = await harness.db.select().from(prices).where(eq(prices.id, audit.id));
  expect(stored[0]?.archivedAt).toBeNull();
});

test("a feature price is refused when the issuer certificate does not allow the feature", async () => {
  const setup = await withRoot(harness);
  const base = `/v1/products/${setup.scope.productId}`;
  for (const code of ["reports", "audit"]) {
    await harness.request(setup.owner, "POST", `${base}/features`, { code });
  }
  await installCeiling(harness, setup, { features: ["reports"], limits: {}, mdl: 86_400 * 400 });
  await harness.db
    .insert(storeSettings)
    .values({ vendorId: setup.scope.vendorId, productId: setup.scope.productId, mode: "test" })
    .onConflictDoNothing();
  const price = (featureKey: string) =>
    harness.request(setup.owner, "POST", "/v1/prices", {
      productId: setup.scope.productId,
      kind: "feature",
      featureKey,
      monthlyAmount: 100,
    });
  expect((await price("reports")).status).toBe(201);
  expect((await price("audit")).json).toMatchObject({ code: "exceeds_issuer_certificate" });
});

test("the currency stays while live prices, add-ons, support prices or subscriptions use it", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const scope = { vendorId, productId, mode: "test" };
  const check = () => harness.db.transaction((tx) => assertCurrencyChangeable(tx, scope));
  await check();
  const price = (
    await harness.request(owner, "POST", "/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 100 })
  ).json as PriceBody;
  await expect(check()).rejects.toMatchObject({ code: "currency_in_use" });
  await harness.request(owner, "POST", `/v1/prices/${price.id}/archive`);
  await check();
  const addon = await harness.request(owner, "POST", "/v1/addons", {
    productId,
    kind: "instances",
    unitOnce: 100,
    maxUnits: 3,
  });
  await expect(check()).rejects.toMatchObject({ code: "currency_in_use" });
  await harness.request(owner, "POST", `/v1/addons/${(addon.json as { id: string }).id}/archive`);
  await check();
  const context = fixtureContextOf(harness, "prices", { vendorId, productId, mode: "test" });
  const plan = await makePlan(context);
  const customer = await makeCustomer(context);
  const license = await makeLicense(context, { plan, customer });
  const connection = await makeStripeConnection(context);
  await makeSubscription(context, { license, connection });
  await expect(check()).rejects.toMatchObject({ code: "currency_in_use" });
});

test("archiving a price or an add-on leaves the subscriptions untouched", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const context = fixtureContextOf(harness, "prices-subscriptions", { vendorId, productId, mode: "test" });
  const plan = await makePlan(context);
  const customer = await makeCustomer(context);
  const license = await makeLicense(context, { plan, customer });
  const connection = await makeStripeConnection(context);
  const subscription = await makeSubscription(context, { license, connection });
  const price = (
    await harness.request(owner, "POST", "/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 100 })
  ).json as PriceBody;
  const addon = (
    await harness.request(owner, "POST", "/v1/addons", { productId, kind: "instances", unitOnce: 100, maxUnits: 3 })
  ).json as { id: string };
  const { subscriptions } = await import("@marquekey/db/subscriptions");
  const before = await harness.db.select().from(subscriptions).where(eq(subscriptions.id, subscription.id));
  await harness.request(owner, "POST", `/v1/prices/${price.id}/archive`);
  await harness.request(owner, "POST", `/v1/addons/${addon.id}/archive`);
  const after = await harness.db.select().from(subscriptions).where(eq(subscriptions.id, subscription.id));
  expect(after).toEqual(before);
});

test("the intervals schema keeps each period once, with a discount up to 90 and one enabled", () => {
  const ok = [
    { interval: "P1M", discountPercent: 0, enabled: true },
    { interval: "P1Y", discountPercent: 20, enabled: true },
  ];
  expect(StoreIntervalsSchema.safeParse(ok).success).toBe(true);
  expect(StoreIntervalsSchema.safeParse([...ok, ok[0]]).success).toBe(false);
  expect(StoreIntervalsSchema.safeParse([{ interval: "P1M", discountPercent: 91, enabled: true }]).success).toBe(false);
  expect(StoreIntervalsSchema.safeParse([{ interval: "P1M", discountPercent: 0, enabled: false }]).success).toBe(false);
  expect(StoreIntervalsSchema.safeParse([]).success).toBe(false);
});

test("a developer writes prices in test and a viewer only reads", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const body = { productId, kind: "plan", planId, monthlyAmount: 1 };
  const viewer = ownerOf(vendorId, { role: "viewer" });
  expect((await harness.request(viewer, "POST", "/v1/prices", body)).status).toBe(403);
  expect((await harness.request(viewer, "GET", `/v1/prices?productId=${productId}`)).status).toBe(200);
  const developer = ownerOf(vendorId, { role: "developer" });
  expect((await harness.request(developer, "POST", "/v1/prices", body)).status).toBe(201);
  expect((await harness.request(owner, "GET", `/v1/prices?productId=${productId}`)).status).toBe(200);
});
