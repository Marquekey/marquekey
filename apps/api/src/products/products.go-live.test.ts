import { expect, test } from "bun:test";
import { products } from "@marquekey/db/products";
import { makeBrand, makeBrandAsset, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makePrice, makeStorePlan } from "@marquekey/db/testing/store-pricing.factory";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("products-go-live");
const harness = useHarness("products_go_live");

interface Item {
  id: string;
  required: boolean;
  done: boolean;
  label: string;
}

let counter = 0;

async function setup() {
  const vendorId = fixtureId(random, "ven_");
  const principal: TestPrincipal = { vendorId, mode: "test", resellerId: null };
  const created = await harness.request(principal, "POST", "/v1/products", {
    slug: `go-live-${counter++}`,
    name: "Go live",
  });
  const productId = (created.json as { id: string }).id;
  const live = createFixtureContext(harness.sql, {
    seed: `go-live:${counter++}`,
    tenant: { vendorId, productId, mode: "live" },
  });
  const root = await harness.request(
    { ...principal, mode: "live" },
    "POST",
    `/v1/products/${productId}/modes/live/root`,
  );
  expect(root.status).toBe(201);
  const plan = await makePlan(live);
  await makeStoreSettings(live, { contactSalesEnabled: true });
  return { principal, productId, live, plan, vendorId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function checklist(s: Setup) {
  const response = await harness.request(s.principal, "GET", `/v1/products/${s.productId}/modes/live/go-live`);
  expect(response.status).toBe(200);
  return response.json as { items: Item[]; ready: boolean };
}

function stateOf(items: Item[]) {
  const state = (item: Item) => {
    if (!item.required) {
      return "off";
    }
    return item.done ? "ok" : "pending";
  };
  return Object.fromEntries(items.map((item) => [item.id, state(item)]));
}

async function publishPricedPlan(s: Setup) {
  await makePrice(s.live, { plan: s.plan });
  await makeStorePlan(s.live, { plan: s.plan, isPublished: true });
}

test("a sales-led product without Stripe, brand or domain goes live with only the root and a plan", async () => {
  const s = await setup();
  const patched = await harness.request(s.principal, "POST", `/v1/products/${s.productId}/sale-mode`, {
    saleMode: "sales_led",
  });
  expect(patched.status).toBe(200);
  const list = await checklist(s);
  expect(list.ready).toBe(true);
  expect(stateOf(list.items)).toMatchObject({
    live_plan: "ok",
    live_root: "ok",
    brand_logo: "off",
    brand_domain: "off",
    store_price: "off",
    sale_channel: "ok",
    snippet_live: "off",
  });
  expect(list.items.find((item) => item.id === "root_backup")).toMatchObject({ required: false, done: false });
  expect(list.items.find((item) => item.id === "snippet_live")).toMatchObject({ required: false, done: false });
  expect(list.items.every((item) => item.label.length > 0)).toBe(true);
  const done = await harness.request(s.principal, "POST", `/v1/products/${s.productId}/modes/live/activate`);
  expect(done.status).toBe(200);
});

test("a self-service product without the store or assisted sales on in live answers live_not_ready with the list", async () => {
  const s = await setup();
  await harness.db.update(products).set({ saleMode: "self_service" }).where(eq(products.id, s.productId));
  await makeStoreSettings(s.live, { contactSalesEnabled: false, storeEnabled: false });
  const list = await checklist(s);
  expect(stateOf(list.items).sale_channel).toBe("pending");
  expect(list.ready).toBe(false);
  const blocked = await harness.request(s.principal, "POST", `/v1/products/${s.productId}/modes/live/activate`);
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "live_not_ready" });
  const pending = (blocked.json as { items: Item[] }).items.filter((item) => item.required && !item.done);
  expect(pending.map((item) => item.id)).toEqual(["sale_channel"]);
  await makeStoreSettings(s.live, { contactSalesEnabled: false, storeEnabled: true });
  expect(stateOf((await checklist(s)).items).sale_channel).toBe("ok");
  await makeStoreSettings(s.live, { contactSalesEnabled: true, storeEnabled: false });
  expect(stateOf((await checklist(s)).items).sale_channel).toBe("ok");
});

test("the portal on in live asks for the brand and its domains but not for a priced plan", async () => {
  const s = await setup();
  await makeStoreSettings(s.live, { portalEnabled: true });
  expect(stateOf((await checklist(s)).items)).toMatchObject({
    brand_logo: "pending",
    brand_domain: "off",
    store_price: "off",
  });
  const brand = await makeBrand(
    createFixtureContext(harness.sql, { seed: `brand:${counter++}`, tenant: s.live.tenant }),
  );
  expect(stateOf((await checklist(s)).items).brand_logo).toBe("pending");
  await makeBrandAsset(s.live, { brand });
  expect(stateOf((await checklist(s)).items).brand_logo).toBe("ok");
  const domain = await makeBrandDomain(s.live, { brand });
  expect(stateOf((await checklist(s)).items).brand_domain).toBe("pending");
  const blocked = await harness.request(s.principal, "POST", `/v1/products/${s.productId}/modes/live/activate`);
  expect(blocked.json).toMatchObject({ code: "live_not_ready" });
  const pending = (blocked.json as { items: Item[] }).items.filter((item) => item.required && !item.done);
  expect(pending.map((item) => item.id)).toEqual(["brand_domain"]);
  await harness.sql`update brand_domains set status = 'verified', verified_at = now() where id = ${domain.id}`;
  const list = await checklist(s);
  expect(stateOf(list.items).brand_domain).toBe("ok");
  expect(list.ready).toBe(true);
});

test("the store on in live needs the brand, verified domains and a published plan with a price", async () => {
  const s = await setup();
  await makeStoreSettings(s.live, { storeEnabled: true });
  expect(stateOf((await checklist(s)).items)).toMatchObject({
    brand_logo: "pending",
    brand_domain: "off",
    store_price: "pending",
  });
  const unpriced = await makeStorePlan(s.live, { plan: s.plan, isPublished: true });
  expect(unpriced.isPublished).toBe(true);
  expect(stateOf((await checklist(s)).items).store_price).toBe("pending");
  await makePrice(s.live, { plan: s.plan });
  const list = await checklist(s);
  expect(stateOf(list.items).store_price).toBe("ok");
  expect(list.ready).toBe(false);
});

test("the store and the portal off in live ask for nothing extra even with a failing domain", async () => {
  const s = await setup();
  const brand = await makeBrand(
    createFixtureContext(harness.sql, { seed: `brand:${counter++}`, tenant: s.live.tenant }),
  );
  await makeBrandDomain(s.live, { brand });
  await publishPricedPlan(s);
  const list = await checklist(s);
  expect(stateOf(list.items)).toMatchObject({ brand_logo: "off", brand_domain: "off", store_price: "off" });
  expect(list.ready).toBe(true);
});

test("the checklist is read by a reader of products and never by another vendor", async () => {
  const s = await setup();
  const developer = await harness.request(
    { ...s.principal, role: "developer" },
    "GET",
    `/v1/products/${s.productId}/modes/live/go-live`,
  );
  expect(developer.status).toBe(200);
  const other = await harness.request(
    { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null },
    "GET",
    `/v1/products/${s.productId}/modes/live/go-live`,
  );
  expect(other.status).toBe(404);
});
