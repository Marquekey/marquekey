import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { productModes, products } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { storePlans } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeBrand } from "@marquekey/db/testing/brands.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makePrice, makeStorePlan } from "@marquekey/db/testing/store-pricing.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { trials } from "@marquekey/db/trials";
import { and, eq } from "drizzle-orm";
import { resellerShops } from "../infra/testing/reseller-shops.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { turnOffStripeSwitches } from "./store-settings.service.ts";

const random = seededRandom("store-settings");
const harness = useHarness("store_settings");
const shops = resellerShops(harness);
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface SettingsView {
  saleMode: string;
  storeEnabled: boolean;
  checkoutEnabled: boolean;
  trialsEnabled: boolean;
  portalEnabled: boolean;
  portalOfflineEnabled: boolean;
  portalDownloadsEnabled: boolean;
  contactSalesEnabled: boolean;
  paymentLinksEnabled: boolean;
}

let counter = 0;
async function newProduct(principal: TestPrincipal = owner()) {
  const response = await harness.request(principal, "POST", "/v1/products", {
    slug: `store-${counter++}`,
    name: "Store product",
  });
  return (response.json as { id: string }).id;
}

function fixtureOf(productId: string, mode: "test" | "live" = "test", tenantVendorId: `ven_${string}` = vendorId) {
  return createFixtureContext(harness.sql, {
    seed: `store-settings:${counter++}`,
    tenant: { vendorId: tenantVendorId, productId, mode },
  });
}

async function patch(productId: string, body: Record<string, unknown>, mode: "test" | "live" = "test") {
  return harness.request(owner({ mode }), "PATCH", `/v1/store-settings/${productId}`, body);
}

async function connectStripe(productId: string, mode: "test" | "live" = "test", tenantVendorId = vendorId) {
  const connection = await makeStripeConnection(fixtureOf(productId, mode, tenantVendorId));
  await harness.db
    .update(productModes)
    .set({ stripeConnectionId: connection.id })
    .where(and(eq(productModes.productId, productId), eq(productModes.mode, mode)));
  return connection;
}

async function publishPlan(productId: string, mode: "test" | "live" = "test") {
  const ctx = fixtureOf(productId, mode);
  const plan = await makePlan(ctx);
  await makePrice(ctx, { plan });
  await makeStorePlan(ctx, { plan, isPublished: true });
  return plan;
}

function missingOf(response: { json: unknown }) {
  return (response.json as { items: { switch: string; missing: string[] }[] }).items;
}

test("a product is created with a store settings row per mode, all switches off", async () => {
  const productId = await newProduct();
  const rows = await harness.db.select().from(storeSettings).where(eq(storeSettings.productId, productId));
  expect(rows.map((row) => row.mode).sort()).toEqual(["live", "test"]);
  for (const row of rows) {
    expect(row).toMatchObject({
      storeEnabled: false,
      checkoutEnabled: false,
      trialsEnabled: false,
      portalEnabled: false,
      portalOfflineEnabled: false,
      portalDownloadsEnabled: false,
      contactSalesEnabled: false,
      paymentLinksEnabled: false,
    });
  }
  const view = await harness.request(owner(), "GET", `/v1/store-settings/${productId}`);
  expect(view.status).toBe(200);
  expect(view.json).toMatchObject({ productId, mode: "test", saleMode: "sales_led", storeEnabled: false });
});

test("the client store needs a published and quotable preset", async () => {
  const productId = await newProduct();
  const denied = await patch(productId, { storeEnabled: true });
  expect(denied.status).toBe(409);
  expect(denied.json).toMatchObject({ code: "store_not_configured" });
  expect(missingOf(denied)).toEqual([{ switch: "storeEnabled", missing: ["published_plan"] }]);
  const ctx = fixtureOf(productId);
  const plan = await makePlan(ctx);
  await makeStorePlan(ctx, { plan, isPublished: true });
  expect((await patch(productId, { storeEnabled: true })).status).toBe(409);
  await makePrice(ctx, { plan });
  const allowed = await patch(productId, { storeEnabled: true });
  expect(allowed.status).toBe(200);
  expect(allowed.json).toMatchObject({ storeEnabled: true });
});

test("a preset that only offers contact sales is quotable without a price", async () => {
  const productId = await newProduct();
  const ctx = fixtureOf(productId);
  const plan = await makePlan(ctx);
  await makeStorePlan(ctx, { plan, isPublished: true, contactSalesOnly: true });
  expect((await patch(productId, { storeEnabled: true })).status).toBe(200);
});

test("an archived plan does not make the store quotable", async () => {
  const productId = await newProduct();
  const plan = await publishPlan(productId);
  await harness.sql`update plans set archived_at = now() where id = ${plan.id}`;
  expect(missingOf(await patch(productId, { storeEnabled: true }))).toEqual([
    { switch: "storeEnabled", missing: ["published_plan"] },
  ]);
});

test("checkout and payment links need Stripe connected and active in the mode", async () => {
  const productId = await newProduct();
  for (const name of ["checkoutEnabled", "paymentLinksEnabled"]) {
    const denied = await patch(productId, { [name]: true });
    expect(denied.status).toBe(409);
    expect(denied.json).toMatchObject({ code: "store_not_configured" });
    expect(missingOf(denied)).toEqual([{ switch: name, missing: ["stripe_connection"] }]);
  }
  const connection = await connectStripe(productId);
  const allowed = await patch(productId, { checkoutEnabled: true, paymentLinksEnabled: true });
  expect(allowed.status).toBe(200);
  expect(allowed.json).toMatchObject({ checkoutEnabled: true, paymentLinksEnabled: true });
  await patch(productId, { checkoutEnabled: false, paymentLinksEnabled: false });
  await harness.sql`update stripe_connections set status = 'revoked' where id = ${connection.id}`;
  expect((await patch(productId, { checkoutEnabled: true })).json).toMatchObject({ code: "store_not_configured" });
});

test("the store with checkout on needs Stripe too", async () => {
  const productId = await newProduct();
  await publishPlan(productId);
  const denied = await patch(productId, { storeEnabled: true, checkoutEnabled: true });
  expect(missingOf(denied)).toEqual(
    expect.arrayContaining([
      { switch: "storeEnabled", missing: ["stripe_connection"] },
      { switch: "checkoutEnabled", missing: ["stripe_connection"] },
    ]),
  );
  await connectStripe(productId);
  expect((await patch(productId, { storeEnabled: true, checkoutEnabled: true })).status).toBe(200);
});

test("trials need a plan with a trial term and a valid duration", async () => {
  const productId = await newProduct();
  const denied = await patch(productId, { trialsEnabled: true });
  expect(denied.json).toMatchObject({ code: "store_not_configured" });
  expect(missingOf(denied)).toEqual([{ switch: "trialsEnabled", missing: ["trial_plan"] }]);
  await makePlan(fixtureOf(productId), { termDefault: "trial" });
  expect((await patch(productId, { trialsEnabled: true, trial: { days: 91 } })).status).toBeGreaterThanOrEqual(400);
  const allowed = await patch(productId, { trialsEnabled: true, trial: { days: 30 } });
  expect(allowed.status).toBe(200);
  const [row] = await harness.db
    .select()
    .from(storeSettings)
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  expect(row?.trial).toEqual({ days: 30 });
});

test("the portal needs nothing and the offline page needs the portal", async () => {
  const productId = await newProduct();
  const denied = await patch(productId, { portalOfflineEnabled: true });
  expect(denied.json).toMatchObject({ code: "store_not_configured" });
  expect(missingOf(denied)).toEqual([{ switch: "portalOfflineEnabled", missing: ["portal"] }]);
  expect((await patch(productId, { portalEnabled: true, portalOfflineEnabled: true })).status).toBe(200);
  expect((await patch(productId, { portalDownloadsEnabled: true })).status).toBe(200);
});

test("contact sales needs a destination: emails, the default brand email or a webhook", async () => {
  const productId = await newProduct();
  const denied = await patch(productId, { contactSalesEnabled: true });
  expect(denied.json).toMatchObject({ code: "store_not_configured" });
  expect(missingOf(denied)).toEqual([{ switch: "contactSalesEnabled", missing: ["contact_destination"] }]);
  const allowed = await patch(productId, {
    contactSalesEnabled: true,
    contactSales: { emails: ["Sales@Example.com"] },
  });
  expect(allowed.status).toBe(200);
  expect(allowed.json).toMatchObject({ contactSales: { emails: ["sales@example.com"] } });
  const limit = 5;
  const many = await patch(productId, {
    contactSales: { emails: Array.from({ length: limit + 1 }, (_, index) => `s${index}@example.com`) },
  });
  expect(many.status).toBeGreaterThanOrEqual(400);

  const withHook = await newProduct();
  expect((await patch(withHook, { contactSalesEnabled: true })).status).toBe(409);
  await makeWebhook(fixtureOf(withHook), { events: ["sales.contact_requested"], productIds: [withHook] });
  expect((await patch(withHook, { contactSalesEnabled: true })).status).toBe(200);

  const brandedVendor = fixtureId(random, "ven_");
  const branded = owner({ vendorId: brandedVendor });
  const withBrand = await newProduct(branded);
  await makeBrand(fixtureOf(withBrand, "test", brandedVendor), {
    isDefault: true,
    supportEmail: "help@example.com",
  });
  const response = await harness.request(branded, "PATCH", `/v1/store-settings/${withBrand}`, {
    contactSalesEnabled: true,
  });
  expect(response.status).toBe(200);
});

test("live checkout, payment links and trials need Go live, a live connection and the Stripe emails confirmation", async () => {
  const productId = await newProduct();
  const denied = await patch(productId, { checkoutEnabled: true, trialsEnabled: true }, "live");
  expect(denied.status).toBe(409);
  expect(denied.json).toMatchObject({ code: "live_not_ready" });
  const items = missingOf(denied);
  expect(items).toEqual(
    expect.arrayContaining([
      { switch: "checkoutEnabled", missing: ["stripe_connection", "went_live", "stripe_emails_confirmation"] },
      { switch: "trialsEnabled", missing: ["went_live", "trial_plan"] },
    ]),
  );
  await harness.db
    .update(productModes)
    .set({ wentLiveAt: FIXED_NOW })
    .where(and(eq(productModes.productId, productId), eq(productModes.mode, "live")));
  await connectStripe(productId, "live");
  const unconfirmed = await patch(productId, { checkoutEnabled: true }, "live");
  expect(missingOf(unconfirmed)).toEqual([{ switch: "checkoutEnabled", missing: ["stripe_emails_confirmation"] }]);
  const confirmed = await patch(productId, { checkoutEnabled: true, confirmStripeEmails: true }, "live");
  expect(confirmed.status).toBe(200);
  expect(confirmed.json).toMatchObject({ mode: "live", checkoutEnabled: true });
  const [test] = await harness.db
    .select()
    .from(storeSettings)
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  expect(test?.checkoutEnabled).toBe(false);
});

test("turning switches off never changes licenses, activations, subscriptions or trials", async () => {
  const productId = await newProduct();
  await connectStripe(productId);
  await publishPlan(productId);
  await makePlan(fixtureOf(productId), { termDefault: "trial" });
  const everything = {
    storeEnabled: true,
    checkoutEnabled: true,
    trialsEnabled: true,
    portalEnabled: true,
    portalOfflineEnabled: true,
    portalDownloadsEnabled: true,
    contactSalesEnabled: true,
    paymentLinksEnabled: true,
    contactSales: { emails: ["sales@example.com"] },
  };
  expect((await patch(productId, everything)).status).toBe(200);

  const ctx = fixtureOf(productId);
  const connection = await makeStripeConnection(ctx);
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  await makeActivation(ctx, { license });
  await makeSubscription(ctx, { license, connection });
  const snapshot = async () => ({
    licenses: await harness.db.select().from(licenses).where(eq(licenses.productId, productId)),
    activations: await harness.db.select().from(activations).where(eq(activations.productId, productId)),
    subscriptions: await harness.db.select().from(subscriptions).where(eq(subscriptions.productId, productId)),
    trials: await harness.db.select().from(trials).where(eq(trials.productId, productId)),
  });
  const before = await snapshot();
  expect(before.licenses).toHaveLength(1);
  expect(before.activations).toHaveLength(1);
  expect(before.subscriptions).toHaveLength(1);

  const off = await patch(productId, {
    storeEnabled: false,
    checkoutEnabled: false,
    trialsEnabled: false,
    portalEnabled: false,
    portalOfflineEnabled: false,
    portalDownloadsEnabled: false,
    contactSalesEnabled: false,
    paymentLinksEnabled: false,
  });
  expect(off.status).toBe(200);
  expect(off.json).toMatchObject({ storeEnabled: false, checkoutEnabled: false, paymentLinksEnabled: false });
  expect(await snapshot()).toEqual(before);
  const sale = await harness.request(owner(), "POST", `/v1/products/${productId}/sale-mode`, { saleMode: "sales_led" });
  expect(sale.status).toBe(200);
  expect(await snapshot()).toEqual(before);
});

test("sales_led turns on the portal, payment links and contact sales, and turns off store, checkout and trials", async () => {
  const productId = await newProduct();
  await connectStripe(productId);
  await publishPlan(productId);
  await makePlan(fixtureOf(productId), { termDefault: "trial" });
  await patch(productId, {
    storeEnabled: true,
    checkoutEnabled: true,
    trialsEnabled: true,
    contactSales: { emails: ["sales@example.com"] },
  });
  const response = await harness.request(owner(), "POST", `/v1/products/${productId}/sale-mode`, {
    saleMode: "sales_led",
  });
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({
    skipped: [],
    settings: {
      saleMode: "sales_led",
      storeEnabled: false,
      checkoutEnabled: false,
      trialsEnabled: false,
      portalEnabled: true,
      paymentLinksEnabled: true,
      contactSalesEnabled: true,
    },
  });
  const [product] = await harness.db.select().from(products).where(eq(products.id, productId));
  expect(product?.saleMode).toBe("sales_led");
});

test("self_service turns on the store, checkout, trials and the portal and leaves the rest", async () => {
  const productId = await newProduct();
  await connectStripe(productId);
  await publishPlan(productId);
  await makePlan(fixtureOf(productId), { termDefault: "trial" });
  await patch(productId, { paymentLinksEnabled: true });
  const response = await harness.request(owner(), "POST", `/v1/products/${productId}/sale-mode`, {
    saleMode: "self_service",
  });
  expect(response.json).toMatchObject({
    skipped: [],
    settings: {
      saleMode: "self_service",
      storeEnabled: true,
      checkoutEnabled: true,
      trialsEnabled: true,
      portalEnabled: true,
      contactSalesEnabled: false,
      paymentLinksEnabled: true,
    },
  });
});

test("hybrid adds contact sales and reports what it could not turn on with its requirement", async () => {
  const productId = await newProduct();
  const response = await harness.request(owner(), "POST", `/v1/products/${productId}/sale-mode`, {
    saleMode: "hybrid",
  });
  expect(response.status).toBe(200);
  const body = response.json as { settings: SettingsView; skipped: { switch: string; missing: string[] }[] };
  expect(body.settings).toMatchObject({
    saleMode: "hybrid",
    storeEnabled: false,
    checkoutEnabled: false,
    trialsEnabled: false,
    contactSalesEnabled: false,
    portalEnabled: true,
  });
  expect(body.skipped).toEqual([
    { switch: "storeEnabled", missing: ["published_plan"] },
    { switch: "checkoutEnabled", missing: ["stripe_connection"] },
    { switch: "trialsEnabled", missing: ["trial_plan"] },
    { switch: "contactSalesEnabled", missing: ["contact_destination"] },
  ]);
  const rows = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.productId, productId), eq(events.action, "store.sale_mode_changed")));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ mode: "test" });
});

test("changing a switch records store.settings_updated with what changed, and a no-op records nothing", async () => {
  const productId = await newProduct();
  await patch(productId, { portalEnabled: true });
  await patch(productId, { portalEnabled: true });
  const rows = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.productId, productId), eq(events.action, "store.settings_updated")));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.data).toMatchObject({ productId, changes: { portalEnabled: true } });
});

test("settings of a product of another vendor look like a missing product", async () => {
  const productId = await newProduct();
  const other = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const response = await harness.request(other, "PATCH", `/v1/store-settings/${productId}`, { portalEnabled: true });
  expect(response.status).toBe(404);
});

test("everyone reads the switches, only owners, admins and developers in test change them", async () => {
  const productId = await newProduct();
  for (const role of ["developer", "sales", "support", "viewer", "admin"] as const) {
    const response = await harness.request(owner({ role }), "GET", `/v1/store-settings/${productId}`);
    expect(response.status).toBe(200);
  }
  for (const role of ["sales", "support", "viewer"] as const) {
    const response = await harness.request(owner({ role }), "PATCH", `/v1/store-settings/${productId}`, {
      portalEnabled: true,
    });
    expect(response.status).toBe(403);
  }
  const developer = await harness.request(owner({ role: "developer" }), "PATCH", `/v1/store-settings/${productId}`, {
    portalEnabled: true,
  });
  expect(developer.status).toBe(200);
});

test("the store plans of a product stay as they were when the sale mode changes", async () => {
  const productId = await newProduct();
  await publishPlan(productId);
  const before = await harness.db.select().from(storePlans).where(eq(storePlans.productId, productId));
  await harness.request(owner(), "POST", `/v1/products/${productId}/sale-mode`, { saleMode: "self_service" });
  expect(await harness.db.select().from(storePlans).where(eq(storePlans.productId, productId))).toEqual(before);
});

test("turnOffStripeSwitches turns off checkout and payment links of the given products and mode only", async () => {
  const fresh = fixtureId(random, "ven_");
  const principal = owner({ vendorId: fresh });
  const first = await newProduct(principal);
  const second = await newProduct(principal);
  await connectStripe(first, "test", fresh);
  await connectStripe(second, "test", fresh);
  const on = (id: string, body: Record<string, unknown>) =>
    harness.request(principal, "PATCH", `/v1/store-settings/${id}`, body);
  await on(first, { checkoutEnabled: true, paymentLinksEnabled: true, portalEnabled: true });
  await on(second, { checkoutEnabled: true });
  const ctx = fixtureOf(first, "test", fresh);
  const connection = await makeStripeConnection(ctx);
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  await makeSubscription(ctx, { license, connection });
  const before = await harness.db.select().from(subscriptions).where(eq(subscriptions.productId, first));
  const changed = await harness.db.transaction((tx) =>
    turnOffStripeSwitches(
      tx,
      { type: "system" },
      { vendorId: fresh, mode: "test", productIds: [first], at: FIXED_NOW },
    ),
  );
  expect(changed).toEqual([first]);
  const view = await harness.request(principal, "GET", `/v1/store-settings/${first}`);
  expect(view.json).toMatchObject({ checkoutEnabled: false, paymentLinksEnabled: false, portalEnabled: true });
  const other = await harness.request(principal, "GET", `/v1/store-settings/${second}`);
  expect(other.json).toMatchObject({ checkoutEnabled: true });
  expect(await harness.db.select().from(subscriptions).where(eq(subscriptions.productId, first))).toEqual(before);
  const again = await harness.db.transaction((tx) =>
    turnOffStripeSwitches(
      tx,
      { type: "system" },
      { vendorId: fresh, mode: "test", productIds: [first], at: FIXED_NOW },
    ),
  );
  expect(again).toEqual([]);
});

test("a plan price counts only with the plans model; losing the last quotable preset with the store on is refused", async () => {
  const productId = await newProduct();
  const ctx = fixtureOf(productId);
  const plan = await makePlan(ctx);
  const price = await makePrice(ctx, { plan });
  const preset = await makeStorePlan(ctx, { plan, isPublished: true });
  const lost = [{ switch: "storeEnabled", missing: ["published_plan"] }];
  await harness.db
    .update(storeSettings)
    .set({ pricingModels: ["calculator"] })
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  expect(missingOf(await patch(productId, { storeEnabled: true }))).toEqual(lost);
  expect((await patch(productId, { pricingModels: ["plans", "calculator"] })).status).toBe(200);
  expect((await patch(productId, { storeEnabled: true })).status).toBe(200);
  for (const [method, path, body] of [
    ["POST", `/v1/prices/${price.id}/archive`, undefined],
    ["PATCH", `/v1/store-plans/${preset.id}`, { isPublished: false }],
    ["DELETE", `/v1/store-plans/${preset.id}`, undefined],
  ] as const) {
    const refused = await harness.request(owner(), method, path, body);
    expect([path, refused.status, (refused.json as { code: string }).code]).toEqual([
      path,
      409,
      "store_not_configured",
    ]);
    expect(missingOf(refused)).toEqual(lost);
  }
  const modelOff = await patch(productId, { pricingModels: ["calculator"] });
  expect([modelOff.status, missingOf(modelOff)]).toEqual([409, lost]);
  expect((await patch(productId, { storeEnabled: false })).status).toBe(200);
  expect((await harness.request(owner(), "POST", `/v1/prices/${price.id}/archive`)).status).toBe(200);
  expect((await harness.request(owner(), "PATCH", `/v1/store-plans/${preset.id}`, { isPublished: false })).status).toBe(
    200,
  );
});

test("the currency must be one Stripe supports", async () => {
  await harness.db.insert(instanceSettings).values({ key: "products.maxPerVendor", value: 1000 });
  const productId = await newProduct();
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "products.maxPerVendor"));
  const refused = await patch(productId, { currency: "xxx" });
  expect(refused.status).toBe(400);
  expect((refused.json as { message: string }).message).toBe("currency: unsupported currency");
  const spanish = await harness.request(
    owner(),
    "PATCH",
    `/v1/store-settings/${productId}`,
    { currency: "xxx" },
    { headers: { "accept-language": "es" } },
  );
  expect((spanish.json as { message: string }).message).toBe("currency: moneda no admitida");
  expect((await patch(productId, { currency: "kwd" })).status).toBe(200);
});

test("a reseller reads the store settings of its product without the sales emails and chat integrations of the vendor", async () => {
  const setup = await shops.vendor();
  const shop = await shops.partner(setup);
  const productId = setup.scope.productId;
  await harness.db
    .update(storeSettings)
    .set({ contactSales: { emails: ["sales@vendor.example"], chatIntegrationIds: ["chat_vendor0000000000000000"] } })
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")));
  const owner: TestPrincipal = { vendorId: setup.scope.vendorId, mode: "test", resellerId: null };
  const own = await harness.request(owner, "GET", `/v1/store-settings/${productId}`);
  expect(own.json).toMatchObject({
    contactSales: { emails: ["sales@vendor.example"], chatIntegrationIds: ["chat_vendor0000000000000000"] },
  });
  const read = await harness.request(shop.admin, "GET", `/v1/store-settings/${productId}`);
  expect(read.status).toBe(200);
  expect(read.json).toMatchObject({ productId, contactSales: { emails: [], chatIntegrationIds: [] } });
  expect(read.text).not.toContain("sales@vendor.example");
  expect(read.text).not.toContain("chat_vendor");
});
