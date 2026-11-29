import { expect, test } from "bun:test";
import { publicLinksV1Schema } from "@marquekey/contracts/public";
import { plans } from "@marquekey/db/plans";
import { paymentProviders } from "@marquekey/db/providers";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makePaymentProvider, makeProviderMapping } from "@marquekey/db/testing/providers.factory";
import { eq } from "drizzle-orm";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { publicShop, setBrandContact, verifiedDomain } from "./testing/links.fixtures.ts";

const harness = useHarness("public_links");
const vendorId = fixtureId(seededRandom("public_links"), "ven_");

const OFF = {
  storeEnabled: false,
  checkoutEnabled: false,
  trialsEnabled: false,
  portalEnabled: false,
  contactSalesEnabled: false,
};

test("every link is null while its switch is off", async () => {
  const shop = await publicShop(harness, vendorId, OFF);
  const response = await shop.get(`/v1/public/links?product=${shop.slug}&mode=test`);
  expect(response.status).toBe(200);
  expect(response.json).toEqual({
    schema: "publicLinks.v1",
    storeUrl: null,
    portalUrl: null,
    buyUrl: null,
    trialUrl: null,
    salesContactUrl: null,
    supportUrl: null,
    trialDays: null,
    upgradeUrls: {},
  });
});

test("each switch turns on its own link, in test mode under the test prefix", async () => {
  const shop = await publicShop(harness, vendorId, OFF);
  await setBrandContact(harness, shop.owner, { supportUrl: "https://acme.example/support" });
  const origin = `http://${shop.host}`;
  const ask = async () => {
    const response = await shop.get(`/v1/public/links?product=${shop.productId}&mode=test`);
    expect(response.status).toBe(200);
    return publicLinksV1Schema.parse(response.json);
  };
  await shop.setSwitches({ storeEnabled: true });
  expect(await ask()).toMatchObject({
    storeUrl: `${origin}/test/${shop.slug}`,
    buyUrl: null,
    trialUrl: null,
    supportUrl: "https://acme.example/support",
  });
  await shop.setSwitches({ checkoutEnabled: true, trialsEnabled: true, trial: { days: 14 } });
  expect(await ask()).toMatchObject({
    buyUrl: `${origin}/test/${shop.slug}/buy`,
    trialUrl: `${origin}/test/${shop.slug}/trial`,
    trialDays: 14,
  });
  await shop.setSwitches({ contactSalesEnabled: true, portalEnabled: true });
  expect(await ask()).toMatchObject({
    salesContactUrl: `${origin}/test/${shop.slug}/contact`,
    portalUrl: `${origin}/test/portal/${shop.slug}`,
  });
  await shop.setSwitches({ storeEnabled: false });
  expect(await ask()).toMatchObject({ storeUrl: null, buyUrl: null, trialUrl: null, trialDays: null });
  expect((await ask()).salesContactUrl).not.toBeNull();
});

test("a priced feature gets an upgrade link when the calculator sells it", async () => {
  const shop = await publicShop(harness, vendorId, {
    storeEnabled: true,
    checkoutEnabled: true,
    pricingModels: ["plans", "calculator"],
  });
  const created = await harness.request(shop.owner, "POST", "/v1/prices", {
    productId: shop.productId,
    kind: "feature",
    featureKey: "reports",
    monthlyAmount: 3000,
  });
  expect(created.status).toBe(201);
  const response = await shop.get(`/v1/public/links?mode=test`);
  expect(response.json).toMatchObject({
    upgradeUrls: { reports: `http://${shop.host}/test/${shop.slug}/buy?feature=reports` },
  });
  await shop.setSwitches({ pricingModels: ["plans"] });
  expect((await shop.get(`/v1/public/links?mode=test`)).json).toMatchObject({ upgradeUrls: {} });
});

test("without a product the host answers for its only product and a host of several asks for one", async () => {
  const shop = await publicShop(harness, vendorId, OFF);
  expect((await shop.get("/v1/public/links?mode=test")).status).toBe(200);
  expect((await shop.get("/v1/public/links?product=nope&mode=test")).status).toBe(404);
  expect((await shop.get(`/v1/public/links?product=${shop.slug}&mode=live`)).status).toBe(404);
  expect(
    (await harness.request(shop.owner, "POST", "/v1/products", { slug: "second-one", name: "Second" })).status,
  ).toBe(201);
  const store = await verifiedDomain(harness, shop.owner, "store.public.test", "store");
  const portal = await verifiedDomain(harness, shop.owner, "portal.public.test", "portal");
  await shop.setSwitches({ storeEnabled: true, portalEnabled: true });
  const several = await store.get("/v1/public/links?mode=test");
  expect(several.status).toBe(400);
  expect(several.json).toMatchObject({ code: "product_required" });
  const named = await store.get(`/v1/public/links?product=${shop.slug}&mode=test`);
  expect(named.json).toMatchObject({
    storeUrl: `http://store.public.test/test/${shop.slug}`,
    portalUrl: `http://portal.public.test/test/${shop.slug}`,
  });
  const fromPortal = await portal.get(`/v1/public/links?product=${shop.slug}&mode=test`);
  expect(fromPortal.json).toMatchObject({ storeUrl: `http://store.public.test/test/${shop.slug}` });
});

test("the public host serves the links of a product by id when the vendor has no verified host", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true, checkoutEnabled: true });
  const response = await harness.request(
    null,
    "GET",
    `http://localhost/v1/public/links?product=${shop.productId}&mode=test`,
  );
  expect(response.status).toBe(200);
  const links = publicLinksV1Schema.parse(response.json);
  expect(links.storeUrl).toStartWith("http://localhost/test/s/");
  expect(links.buyUrl).toStartWith("http://localhost/test/s/");
  const bySlug = await harness.request(null, "GET", `http://localhost/v1/public/links?product=${shop.slug}&mode=test`);
  expect(bySlug.status).toBe(404);
  const none = await harness.request(null, "GET", "http://localhost/v1/public/links?mode=test");
  expect(none.status).toBe(404);
});

test("buyUrl is the checkout URL of a payment source while the Stripe checkout is off", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true, checkoutEnabled: false });
  const ctx = fixtureContextOf(harness, "public_links", { vendorId, productId: shop.productId, mode: "test" });
  const ask = async () =>
    publicLinksV1Schema.parse((await shop.get(`/v1/public/links?product=${shop.slug}&mode=test`)).json);
  expect((await ask()).buyUrl).toBeNull();
  const provider = await makePaymentProvider(ctx);
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, shop.planId));
  if (!plan) {
    throw new Error("no plan");
  }
  await makeProviderMapping(ctx, { provider, plan, interval: "P1M", checkoutUrl: "https://pay.example/buy?item=pro" });
  expect((await ask()).buyUrl).toBe("https://pay.example/buy?item=pro");
  await shop.setSwitches({ storeEnabled: false });
  expect((await ask()).buyUrl).toBeNull();
  await shop.setSwitches({ storeEnabled: true, checkoutEnabled: true });
  expect((await ask()).buyUrl).toBe(`http://${shop.host}/test/${shop.slug}/buy`);
  await shop.setSwitches({ checkoutEnabled: false });
  await harness.db.update(paymentProviders).set({ status: "error" }).where(eq(paymentProviders.id, provider.id));
  expect((await ask()).buyUrl).toBeNull();
});
