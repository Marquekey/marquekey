import { expect, test } from "bun:test";
import { catalogV1Schema } from "@marquekey/contracts/public";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { useHarness } from "../infra/testing.ts";
import { publicShop } from "../links/testing/links.fixtures.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";

const harness = useHarness("public_catalog");
const vendorId = fixtureId(seededRandom("public_catalog"), "ven_");

async function shop() {
  const base = await publicShop(harness, vendorId, {
    storeEnabled: true,
    checkoutEnabled: true,
    pricingModels: ["plans"],
    intervals: [
      { interval: "P1M", discountPercent: 0, enabled: true },
      { interval: "P1Y", discountPercent: 20, enabled: true },
    ],
  });
  const { owner, productId, planId } = base;
  const post = async (path: string, body: unknown) => {
    const response = await harness.request(owner, "POST", path, body);
    expect(response.status).toBe(201);
    return (response.json as { id: string }).id;
  };
  await post("/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 4900, onceAmount: 99_000 });
  await post("/v1/store-plans", { productId, planId, nameLabels: { en: "Pro" }, isPublished: true });
  await post("/v1/store-plans", {
    productId,
    planId,
    nameLabels: { en: "Enterprise", es: "Empresa" },
    isPublished: true,
    contactSalesOnly: true,
  });
  await post("/v1/addons", { productId, kind: "limit", limitKey: "seats", unitMonthly: 500, maxUnits: 100 });
  await post("/v1/addons", { productId, kind: "instances", unitOnce: 9900, maxUnits: 3 });
  await harness.db.transaction((tx) =>
    seedSupportLevels(tx, { vendorId, productId, mode: "test" }, harness.clock.now()),
  );
  return base;
}

test("the public catalog is the store catalog in the stable catalog.v1 shape", async () => {
  const { get, slug } = await shop();
  const store = (await get(`/v1/store/${slug}/catalog`, { "x-store-mode": "test" })).json as {
    plans: { slug: string; name: string; prices: Record<string, number>; perpetualAmount: number | null }[];
    addons: { id: string }[];
    supportLevels: { slug: string }[];
    intervals: { interval: string }[];
  };
  const response = await get(`/v1/public/products/${slug}/catalog?mode=test`);
  expect(response.status).toBe(200);
  const catalog = catalogV1Schema.parse(response.json);
  expect(catalog.product.slug).toBe(slug);
  expect(catalog.intervals.map((entry) => entry.key)).toEqual(
    store.intervals.map((entry) => entry.interval) as (typeof catalog.intervals)[number]["key"][],
  );
  expect(catalog.plans.map((plan) => plan.slug)).toEqual(store.plans.map((plan) => plan.slug));
  expect(catalog.addons.map((addon) => addon.id as string)).toEqual(store.addons.map((addon) => addon.id));
  expect(catalog.supportLevels.map((level) => level.key)).toEqual(store.supportLevels.map((level) => level.slug));
  const open = catalog.plans.find((plan) => !plan.contactSalesOnly);
  const storeOpen = store.plans.find((plan) => plan.prices.P1M !== undefined);
  expect(open).toBeDefined();
  expect(storeOpen).toBeDefined();
  expect(open?.prices).toEqual(storeOpen?.prices as Record<string, number>);
  expect(open?.oncePrice).toBe(storeOpen?.perpetualAmount ?? null);
  expect(open?.buyUrl).toBe(`http://${new URL(open?.buyUrl ?? "").host}/test/${slug}/buy?plan=${open?.slug}`);
  expect(catalog.addons.every((addon) => addon.label.length > 0)).toBe(true);
});

test("a contact sales only plan shows no price and no buy link", async () => {
  const { get, slug } = await shop();
  const catalog = catalogV1Schema.parse((await get(`/v1/public/products/${slug}/catalog?mode=test`)).json);
  const hidden = catalog.plans.filter((plan) => plan.contactSalesOnly);
  expect(hidden).toHaveLength(1);
  expect(hidden[0]?.prices).toEqual({ P1M: null, P1Y: null });
  expect(hidden[0]?.oncePrice).toBeNull();
  expect(hidden[0]?.buyUrl).toBeNull();
});

test("without checkout there are no buy links", async () => {
  const { get, slug, setSwitches } = await shop();
  await setSwitches({ checkoutEnabled: false });
  const catalog = catalogV1Schema.parse((await get(`/v1/public/products/${slug}/catalog?mode=test`)).json);
  expect(catalog.plans.every((plan) => plan.buyUrl === null)).toBe(true);
});

test("the plans come in the requested language", async () => {
  const { get, slug } = await shop();
  const catalog = catalogV1Schema.parse((await get(`/v1/public/products/${slug}/catalog?mode=test&locale=es`)).json);
  expect(catalog.plans.map((plan) => plan.name)).toContain("Empresa");
});

test("a catalog is cached for five minutes and revalidated with its ETag", async () => {
  const { get, slug } = await shop();
  const first = await get(`/v1/public/products/${slug}/catalog?mode=test`);
  const etag = first.headers.get("etag") ?? "";
  expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
  expect(first.headers.get("cache-control")).toBe("public, max-age=300");
  const again = await get(`/v1/public/products/${slug}/catalog?mode=test`, { "if-none-match": etag });
  expect(again.status).toBe(304);
  expect(again.text).toBe("");
  const changed = await get(`/v1/public/products/${slug}/catalog?mode=test&locale=es`, { "if-none-match": etag });
  expect(changed.status).toBe(200);
});

test("a closed store, an unknown product and another mode have no catalog", async () => {
  const { get, slug, setSwitches } = await shop();
  expect((await get("/v1/public/products/nope/catalog?mode=test")).status).toBe(404);
  expect((await get(`/v1/public/products/${slug}/catalog?mode=live`)).status).toBe(404);
  await setSwitches({ storeEnabled: false });
  const closed = await get(`/v1/public/products/${slug}/catalog?mode=test`);
  expect(closed.status).toBe(404);
  expect(closed.json).toMatchObject({ code: "store_disabled" });
});
