import { expect, test } from "bun:test";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeSettings } from "@marquekey/db/store-settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { newPlan, storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";

const harness = useHarness("store_quote");
const vendorId = fixtureId(seededRandom("store_quote"), "ven_");

let hosts = 0;

async function shop(extra: Partial<typeof storeSettings.$inferInsert> = {}) {
  const base = await storeProduct(harness, vendorId, {
    pricingModels: ["plans", "calculator"],
    intervals: [
      { interval: "P1M", discountPercent: 0, enabled: true },
      { interval: "P3M", discountPercent: 5, enabled: true },
      { interval: "P1Y", discountPercent: 20, enabled: true },
    ],
    storeEnabled: true,
    ...extra,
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
  await harness.db
    .update(storeSettings)
    .set({ allFeaturesMonthly: 5000 })
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  const proPreset = await post("/v1/store-plans", {
    productId,
    planId,
    nameLabels: { en: "Pro" },
    isPublished: true,
  });
  const calculatorPreset = await post("/v1/store-plans", {
    productId,
    planId,
    nameLabels: { en: "Pair" },
    features: ["reports", "audit"],
    isPublished: true,
  });
  const draftPreset = await post("/v1/store-plans", { productId, planId, nameLabels: { en: "Draft" } });
  const seats = await post("/v1/addons", {
    productId,
    kind: "limit",
    limitKey: "seats",
    unitMonthly: 500,
    unitOnce: 5000,
    maxUnits: 100,
  });
  const extraInstances = await post("/v1/addons", { productId, kind: "instances", unitOnce: 9900, maxUnits: 3 });
  const businessPlan = await newPlan(harness, owner, productId, {
    features: ["reports"],
    limits: { seats: 5 },
  });
  await post("/v1/prices", { productId, kind: "plan", planId: businessPlan, monthlyAmount: 9900 });
  const business = await post("/v1/store-plans", {
    productId,
    planId: businessPlan,
    nameLabels: { en: "Business" },
    isPublished: true,
  });
  const scope = { vendorId, productId, mode: "test" };
  await harness.db.transaction((tx) => seedSupportLevels(tx, scope, harness.clock.now()));
  const levels = (
    (await harness.request(owner, "GET", `/v1/support-levels?productId=${productId}`)).json as {
      data: { id: string; slug: string }[];
    }
  ).data;
  for (const [slug, monthlyAmount] of [
    ["standard", 5000],
    ["priority", 15_000],
  ] as const) {
    const level = levels.find((item) => item.slug === slug);
    expect((await harness.request(owner, "PATCH", `/v1/support-levels/${level?.id}`, { monthlyAmount })).status).toBe(
      200,
    );
  }
  expect(
    (
      await harness.request(owner, "PUT", `/v1/plans/${businessPlan}/store-terms`, {
        allowsOffline: true,
        offlineMinInterval: "P1Y",
        includedSupportLevel: "standard",
        perpetualIncludedInstances: 1,
      })
    ).status,
  ).toBe(200);
  const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
  const host = `store-${hosts++}.quote.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(seededRandom(host), "phost_"),
    vendorId,
    productId,
    mode: "test",
    host,
    source: "txt",
    verificationToken: "token",
    verifiedAt: harness.clock.now(),
  });
  const vendorQuote = (body: Record<string, unknown>) =>
    harness.request(owner, "POST", "/v1/store-plans/quote", { productId, ...body });
  const publicQuote = (body: unknown, at = host, path = slug) =>
    harness.request(null, "POST", `http://${at}/v1/store/${path}/quote`, body);
  return {
    ...base,
    vendorQuote,
    publicQuote,
    host,
    slug,
    ids: { proPreset, calculatorPreset, draftPreset, business, seats, extraInstances, businessPlan },
  };
}

test("a fixed price plan is quoted with the period discount, instances and a limit add-on", async () => {
  const { publicQuote, ids } = await shop();
  const monthly = await publicQuote({ storePlanId: ids.proPreset, interval: "P1M", instances: 1 });
  expect(monthly.status).toBe(200);
  expect(monthly.json).toMatchObject({
    kind: "subscription",
    model: "plans",
    currency: "usd",
    perInstance: 4900,
    amount: 4900,
  });
  const yearly = await publicQuote({
    storePlanId: ids.business,
    interval: "P1Y",
    instances: 3,
    addons: [{ addonId: ids.seats, units: 2 }],
  });
  expect(yearly.json).toMatchObject({
    base: 9900,
    addonsBase: 1000,
    perInstance: 8720,
    supportPerMonth: 0,
    perMonth: 26_160,
    amount: 313_920,
  });
});

test("the vendor route quotes the same as the store", async () => {
  const { publicQuote, vendorQuote, ids } = await shop();
  const body = { storePlanId: ids.calculatorPreset, interval: "P3M", instances: 2 };
  const asStore = await publicQuote(body);
  const asVendor = await vendorQuote(body);
  expect(asVendor.status).toBe(200);
  expect(asVendor.json).toEqual(asStore.json);
  expect(asStore.json).toMatchObject({ model: "calculator", base: 5000, perInstance: 4750, amount: 28_500 });
});

test("a calculator selection is capped at the price of every feature", async () => {
  const { publicQuote } = await shop();
  const both = await publicQuote({ features: ["reports", "audit"], interval: "P1M", instances: 1 });
  expect(both.json).toMatchObject({ model: "calculator", base: 5000, storePlanId: null, amount: 5000 });
  const one = await publicQuote({ features: ["reports"], interval: "P1Y", instances: 1 });
  expect(one.json).toMatchObject({ base: 3000, perInstance: 2400, amount: 28_800 });
  const unpriced = await publicQuote({ features: ["beta"], interval: "P1M", instances: 1 });
  expect(unpriced.status).toBe(422);
  expect(unpriced.json).toMatchObject({ code: "invalid_terms" });
});

test("an included support level charges the difference and a lower level is not offered", async () => {
  const { publicQuote, ids } = await shop();
  const quote = (supportLevel?: string) =>
    publicQuote({
      storePlanId: ids.business,
      interval: "P1Y",
      instances: 2,
      ...(supportLevel ? { supportLevel } : {}),
    });
  expect((await quote()).json).toMatchObject({ supportLevel: "standard", supportPerMonth: 0, perMonth: 15_840 });
  const priority = await quote("priority");
  expect(priority.json).toMatchObject({ supportLevel: "priority", supportPerMonth: 8000, perMonth: 23_840 });
  const lower = await quote("community");
  expect(lower.status).toBe(422);
  expect(lower.json).toMatchObject({ code: "invalid_addon" });
  expect((await quote("enterprise")).json).toMatchObject({ code: "invalid_addon" });
});

test("a limit add-on needs a plan with that finite limit", async () => {
  const { publicQuote, ids } = await shop();
  const onPro = await publicQuote({
    storePlanId: ids.proPreset,
    interval: "P1M",
    instances: 1,
    addons: [{ addonId: ids.seats, units: 1 }],
  });
  expect(onPro.json).toMatchObject({ code: "invalid_addon" });
  const onBusiness = await publicQuote({
    storePlanId: ids.business,
    interval: "P1M",
    instances: 1,
    addons: [{ addonId: ids.seats, units: 1 }],
  });
  expect(onBusiness.json).toMatchObject({ addonsBase: 500, perInstance: 10_400 });
  const tooMany = await publicQuote({
    storePlanId: ids.business,
    interval: "P1M",
    instances: 1,
    addons: [{ addonId: ids.seats, units: 101 }],
  });
  expect(tooMany.json).toMatchObject({ code: "invalid_addon" });
  const twice = await publicQuote({
    storePlanId: ids.business,
    interval: "P1M",
    instances: 1,
    addons: [
      { addonId: ids.seats, units: 1 },
      { addonId: ids.seats, units: 1 },
    ],
  });
  expect(twice.json).toMatchObject({ code: "invalid_addon" });
  const instancesKind = await publicQuote({
    storePlanId: ids.business,
    interval: "P1M",
    instances: 1,
    addons: [{ addonId: ids.extraInstances, units: 1 }],
  });
  expect(instancesKind.json).toMatchObject({ code: "invalid_addon" });
});

test("a perpetual license adds one-time prices for extra instances and per instance add-ons", async () => {
  const { publicQuote, ids } = await shop();
  const one = await publicQuote({ storePlanId: ids.proPreset, interval: "perpetual", instances: 1 });
  expect(one.json).toMatchObject({ kind: "perpetual", onceAmount: 99_000, amount: 99_000, includedInstances: 1 });
  const three = await publicQuote({ storePlanId: ids.proPreset, interval: "perpetual", instances: 3 });
  expect(three.json).toMatchObject({ extraInstances: 2, instancesAmount: 19_800, amount: 118_800 });
  const tooMany = await publicQuote({ storePlanId: ids.proPreset, interval: "perpetual", instances: 5 });
  expect(tooMany.json).toMatchObject({ code: "invalid_quantity" });
  const noOnce = await publicQuote({ storePlanId: ids.business, interval: "perpetual", instances: 1 });
  expect(noOnce.json).toMatchObject({ code: "invalid_terms" });
  const withSupport = await publicQuote({
    storePlanId: ids.proPreset,
    interval: "perpetual",
    instances: 1,
    supportLevel: "standard",
  });
  expect(withSupport.json).toMatchObject({ code: "invalid_addon" });
  const calculator = await publicQuote({ features: ["reports"], interval: "perpetual", instances: 1 });
  expect(calculator.json).toMatchObject({ code: "invalid_terms" });
});

test("a period that is not offered, an offline instance and a hidden plan are refused", async () => {
  const { publicQuote, ids } = await shop();
  const semester = await publicQuote({ storePlanId: ids.proPreset, interval: "P6M", instances: 1 });
  expect(semester.status).toBe(422);
  expect(semester.json).toMatchObject({ code: "interval_unavailable" });
  const offlineNotAllowed = await publicQuote({
    storePlanId: ids.proPreset,
    interval: "P1Y",
    instances: 1,
    offline: true,
  });
  expect(offlineNotAllowed.json).toMatchObject({ code: "invalid_terms" });
  const offlineShort = await publicQuote({ storePlanId: ids.business, interval: "P3M", instances: 1, offline: true });
  expect(offlineShort.json).toMatchObject({ code: "interval_unavailable" });
  const offline = await publicQuote({ storePlanId: ids.business, interval: "P1Y", instances: 1, offline: true });
  expect(offline.status).toBe(200);
  const draft = await publicQuote({ storePlanId: ids.draftPreset, interval: "P1M", instances: 1 });
  expect(draft.status).toBe(422);
  expect(draft.json).toMatchObject({ code: "not_sold_in_store" });
  const both = await publicQuote({ storePlanId: ids.proPreset, features: ["reports"], interval: "P1M", instances: 1 });
  expect(both.json).toMatchObject({ code: "invalid_terms" });
  const neither = await publicQuote({ interval: "P1M", instances: 1 });
  expect(neither.json).toMatchObject({ code: "invalid_terms" });
});

test("instances stay within the store maximum", async () => {
  const { publicQuote, ids } = await shop({ instancesMax: 4 });
  const quote = (instances: number) => publicQuote({ storePlanId: ids.proPreset, interval: "P1M", instances });
  expect((await quote(4)).status).toBe(200);
  const over = await quote(5);
  expect(over.status).toBe(422);
  expect(over.json).toMatchObject({ code: "invalid_quantity" });
  expect((await quote(0)).status).toBe(400);
});

test("a model that is off is not sold", async () => {
  const { publicQuote, ids } = await shop({ pricingModels: ["calculator"] });
  const preset = await publicQuote({ storePlanId: ids.proPreset, interval: "P1M", instances: 1 });
  expect(preset.json).toMatchObject({ code: "not_sold_in_store" });
  const features = await publicQuote({ features: ["reports"], interval: "P1M", instances: 1 });
  expect(features.status).toBe(200);
  const plansOnly = await shop({ pricingModels: ["plans"] });
  const calculator = await plansOnly.publicQuote({ features: ["reports"], interval: "P1M", instances: 1 });
  expect(calculator.json).toMatchObject({ code: "not_sold_in_store" });
});

test("the public route answers only for a verified store host of that product with the store on", async () => {
  const { publicQuote, host, slug, ids, productId } = await shop();
  const body = { storePlanId: ids.proPreset, interval: "P1M", instances: 1 };
  expect((await publicQuote(body, "unknown.quote.test")).status).toBe(404);
  expect((await publicQuote(body, host, "other-product")).status).toBe(404);
  expect((await publicQuote({ ...body, storePlanId: "spl_missing" })).status).toBe(404);
  await harness.db
    .update(storeSettings)
    .set({ storeEnabled: false })
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  const off = await publicQuote(body);
  expect(off.status).toBe(404);
  expect(off.json).toMatchObject({ code: "store_disabled" });
  expect(slug).not.toBe("");
});

test("the vendor route does not need the store on and does not see another vendor product", async () => {
  const { vendorQuote, ids, productId } = await shop({ storeEnabled: false });
  const body = { storePlanId: ids.proPreset, interval: "P1M", instances: 1 };
  expect((await vendorQuote(body)).status).toBe(200);
  const other = await shop();
  const foreign = await vendorQuote({ ...body, storePlanId: other.ids.proPreset });
  expect(foreign.status).toBe(404);
  const missingProduct = await harness.request(other.owner, "POST", "/v1/store-plans/quote", {
    ...body,
    productId,
    storePlanId: ids.proPreset,
  });
  expect(missingProduct.status).toBe(200);
});

test("a quote above the issuer certificate is refused", async () => {
  const setup = await withRoot(harness);
  await installCeiling(harness, setup, { features: ["reports"], limits: { seats: 3 }, mdl: 86_400 * 400 });
  const base = `/v1/products/${setup.scope.productId}`;
  for (const code of ["reports", "audit"]) {
    await harness.request(setup.owner, "POST", `${base}/features`, { code });
  }
  await harness.request(setup.owner, "POST", `${base}/limits`, { code: "seats" });
  await harness.db
    .update(storeSettings)
    .set({ storeEnabled: true, pricingModels: ["plans", "calculator"] })
    .where(and(eq(storeSettings.productId, setup.scope.productId), eq(storeSettings.mode, "test")));
  const { owner } = setup;
  const productId = setup.scope.productId;
  const planCreated = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: "capped",
    name: "Capped",
    features: ["reports"],
    limits: { seats: 2 },
  });
  const planId = (planCreated.json as { id: string }).id;
  await harness.request(owner, "POST", "/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 100 });
  await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "feature",
    featureKey: "reports",
    monthlyAmount: 100,
  });
  const preset = await harness.request(owner, "POST", "/v1/store-plans", {
    productId,
    planId,
    nameLabels: { en: "Capped" },
    isPublished: true,
  });
  const seats = await harness.request(owner, "POST", "/v1/addons", {
    productId,
    kind: "limit",
    limitKey: "seats",
    unitMonthly: 10,
    maxUnits: 3,
  });
  const storePlanId = (preset.json as { id: string }).id;
  const quote = (extra: Record<string, unknown>) =>
    harness.request(owner, "POST", "/v1/store-plans/quote", {
      productId,
      storePlanId,
      interval: "P1M",
      instances: 1,
      ...extra,
    });
  const addon = (units: number) => ({ addons: [{ addonId: (seats.json as { id: string }).id, units }] });
  expect((await quote(addon(1))).status).toBe(200);
  const limit = await quote(addon(2));
  expect(limit.status).toBe(422);
  expect(limit.json).toMatchObject({ code: "exceeds_issuer_certificate" });
  const instances = await quote({ instances: 11 });
  expect(instances.json).toMatchObject({ code: "exceeds_issuer_certificate" });
});

test("the public catalog lists the published presets with the price per period, add-ons and support", async () => {
  const { owner, host, slug, ids, productId } = await shop();
  const response = await harness.request(null, "GET", `http://${host}/v1/store/${slug}/catalog`);
  expect(response.status).toBe(200);
  const catalog = response.json as {
    mode: string;
    currency: string;
    models: string[];
    intervals: { interval: string; discountPercent: number }[];
    plans: {
      id: string;
      name: string;
      prices: Record<string, number>;
      perpetualAmount: number | null;
      isCalculatorPreset: boolean;
      limits: { code: string; value: number }[];
      allowsOffline: boolean;
    }[];
    calculator: { features: { code: string; monthlyAmount: number }[]; allFeaturesMonthly: number | null } | null;
    addons: { kind: string; limitKey: string | null }[];
    supportLevels: { slug: string; monthlyAmount: number }[];
  };
  expect(catalog.mode).toBe("test");
  expect(catalog.currency).toBe("usd");
  expect(catalog.models).toEqual(["plans", "calculator"]);
  expect(catalog.intervals.map((entry) => entry.interval)).toEqual(["P1M", "P3M", "P1Y"]);
  expect(catalog.plans.map((plan) => plan.name).sort()).toEqual(["Business", "Pair", "Pro"]);
  expect(catalog.plans.map((plan) => plan.id)).not.toContain(ids.draftPreset);
  const pro = catalog.plans.find((plan) => plan.id === ids.proPreset);
  expect(pro?.prices).toEqual({ P1M: 4900, P3M: 4655, P1Y: 3920 });
  expect(pro?.perpetualAmount).toBe(99_000);
  const business = catalog.plans.find((plan) => plan.id === ids.business);
  expect(business?.allowsOffline).toBe(true);
  expect(business?.limits).toEqual([expect.objectContaining({ code: "seats", value: 5 })]);
  const pair = catalog.plans.find((plan) => plan.id === ids.calculatorPreset);
  expect(pair?.isCalculatorPreset).toBe(true);
  expect(pair?.prices.P1M).toBe(5000);
  expect(catalog.calculator?.features).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "reports", monthlyAmount: 3000 }),
      expect.objectContaining({ code: "audit", monthlyAmount: 4000 }),
    ]),
  );
  expect(catalog.calculator?.allFeaturesMonthly).toBe(5000);
  expect(catalog.addons.map((addon) => addon.kind).sort()).toEqual(["instances", "limit"]);
  expect(catalog.supportLevels.find((level) => level.slug === "priority")?.monthlyAmount).toBe(15_000);
  expect(catalog.supportLevels.find((level) => level.slug === "community")?.monthlyAmount).toBe(0);
  expect(
    (await harness.request(owner, "PATCH", `/v1/store-plans/${ids.proPreset}`, { isPublished: false })).status,
  ).toBe(200);
  const after = (await harness.request(null, "GET", `http://${host}/v1/store/${slug}/catalog`)).json as {
    plans: { id: string }[];
  };
  expect(after.plans.map((plan) => plan.id)).not.toContain(ids.proPreset);
  expect(productId).toBeDefined();
});

test("the catalog and the product list answer only for a served host, a known product and an enabled store", async () => {
  const { host, slug, productId, owner } = await shop();
  const products = await harness.request(null, "GET", `http://${host}/v1/store/products`);
  expect(products.json).toEqual({ data: [{ slug, name: expect.any(String) }] });
  expect((await harness.request(null, "GET", `http://${host}/v1/store/nope/catalog`)).status).toBe(404);
  expect((await harness.request(null, "GET", `http://unknown.quote.test/v1/store/${slug}/catalog`)).status).toBe(404);
  expect((await harness.request(null, "GET", `http://unknown.quote.test/v1/store/products`)).status).toBe(404);
  expect(
    (await harness.request(owner, "PATCH", `/v1/store-settings/${productId}`, { storeEnabled: false })).status,
  ).toBe(200);
  const off = await harness.request(null, "GET", `http://${host}/v1/store/${slug}/catalog`);
  expect(off.status).toBe(404);
  expect(off.json).toMatchObject({ code: "store_disabled" });
  expect((await harness.request(null, "GET", `http://${host}/v1/store/products`)).json).toEqual({ data: [] });
});

test("the test prefix of the store asks for test mode and is checked against the host", async () => {
  const { host, slug, ids } = await shop();
  const quote = (mode: string) =>
    harness.request(
      null,
      "POST",
      `http://${host}/v1/store/${slug}/quote`,
      { storePlanId: ids.proPreset, interval: "P1M", instances: 1 },
      { headers: { "x-store-mode": mode } },
    );
  expect((await quote("test")).status).toBe(200);
  expect((await quote("live")).status).toBe(404);
  expect((await quote("staging")).status).toBe(400);
  const catalog = await harness.request(null, "GET", `http://${host}/v1/store/${slug}/catalog`, undefined, {
    headers: { "x-store-mode": "live" },
  });
  expect(catalog.status).toBe(404);
});

test("quoting has no effect: a developer quotes in live and still cannot create a preset there", async () => {
  const { owner, productId, planId, ids } = await shop();
  const developerInLive = { ...owner, role: "developer" as const, mode: "live" as const };
  const quote = await harness.request(developerInLive, "POST", "/v1/store-plans/quote", {
    productId,
    storePlanId: ids.proPreset,
    interval: "P1M",
    instances: 1,
  });
  expect(quote.status).not.toBe(403);
  const preset = await harness.request(developerInLive, "POST", "/v1/store-plans", {
    productId,
    planId,
    nameLabels: { en: "Live preset" },
  });
  expect(preset.status).toBe(403);
  expect(preset.json).toMatchObject({ code: "forbidden", permission: "store:manage" });
});
