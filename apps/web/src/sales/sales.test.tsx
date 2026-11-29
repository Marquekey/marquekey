import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Role } from "../infra/session.ts";
import { infinite, render, seedMe } from "../infra/testing.tsx";
import type { StorePlan } from "../pricing/pricing.queries.ts";
import type { StoreSettings } from "./sales.queries.ts";

const { Page } = await import("./sales.page.tsx");
const { storeSettingsQuery } = await import("./sales.queries.ts");
const { canDo } = await import("../infra/can.ts");
const { Page: PricingPage } = await import("../pricing/pricing.page.tsx");
const { storePlansQuery } = await import("../pricing/pricing.queries.ts");
const { productStore } = await import("../infra/product.ts");
const { LicenseCommercial } = await import("../licenses/licenses.commercial.tsx");

after(() => productStore.set("ven_1", null));

const settings: StoreSettings = {
  productId: "prod_1",
  mode: "test",
  saleMode: "hybrid",
  storeEnabled: true,
  checkoutEnabled: false,
  trialsEnabled: false,
  portalEnabled: true,
  portalOfflineEnabled: false,
  portalDownloadsEnabled: false,
  contactSalesEnabled: true,
  paymentLinksEnabled: false,
  pricingModels: ["plans"],
  currency: "usd",
  intervals: [{ interval: "P1M", discountPercent: 0, enabled: true }],
  allFeaturesMonthly: null,
  instancesMax: null,
  renewalMarginDays: null,
  dunningSuspendAfterDays: null,
  deepLinkScheme: null,
  contactSales: { emails: ["sales@acme.example"], chatIntegrationIds: [] },
  trial: { days: 14 },
  updatedAt: "2026-10-01T00:00:00Z",
};

const preset: StorePlan = {
  id: "stp_1",
  productId: "prod_1",
  planId: "plan_1",
  nameLabels: { en: "Team" },
  defaultInterval: "P1M" as const,
  defaultInstances: 1,
  isPublished: false,
  sortOrder: 0,
  contactSalesOnly: false,
  isShownInStore: false,
  hiddenReason: "draft" as const,
};

function seedFor(role: Role) {
  return (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client, role);
    client.setQueryData(storeSettingsQuery("prod_1").queryKey, settings);
    client.setQueryData(storePlansQuery("prod_1").queryKey, infinite([preset]));
  };
}

test("without a product selected the page asks to choose one", () => {
  productStore.set("ven_1", null);
  const html = render(Page, { seed: (client) => seedMe(client) });
  assert.match(html, /Choose a product/);
});

test("an owner sees the sale mode, every switch with its requirement and can save", () => {
  productStore.set("ven_1", "prod_1");
  const html = render(Page, { seed: seedFor("owner") });
  assert.match(html, /Sales-led/);
  assert.match(html, /Hybrid/);
  assert.match(html, /Needs Stripe connected and active in this mode\./);
  assert.match(html, /Offline activation in the portal/);
  assert.match(html, /sales@acme\.example/);
  assert.match(html, /Save/);
  assert.doesNotMatch(html, /Changing them needs an owner or admin/);
});

test("support, sales and viewer read the settings but cannot change them", () => {
  productStore.set("ven_1", "prod_1");
  for (const role of ["support", "sales", "viewer"] as const) {
    const html = render(Page, { seed: seedFor(role) });
    assert.match(html, /Changing them needs an owner or admin/, role);
    assert.match(html, /disabled=""/, role);
    assert.doesNotMatch(html, />Save</, role);
  }
});

test("a developer manages the store in test mode only", () => {
  assert.equal(canDo("developer", "test", "store:manage"), true);
  assert.equal(canDo("developer", "live", "store:manage"), false);
  assert.equal(canDo("admin", "live", "store:manage"), true);
  assert.equal(canDo("sales", "test", "store:manage"), false);
});

test("pricing lists presets with why a draft is hidden and hides editing from read-only roles", () => {
  productStore.set("ven_1", "prod_1");
  const owner = render(PricingPage, { seed: seedFor("owner") });
  assert.match(owner, /Team/);
  assert.match(owner, /Not published/);
  assert.match(owner, /Add a preset/);
  assert.match(owner, /Models and periods/);
  const viewer = render(PricingPage, { seed: seedFor("viewer") });
  assert.match(viewer, /Team/);
  assert.match(viewer, /View terms/);
  assert.doesNotMatch(viewer, /Add a preset/);
  assert.doesNotMatch(viewer, />Delete</);
});

test("the commercial terms of a license can be edited by sales and above but only read by support", () => {
  const commercial = {
    licenseId: "lic_1",
    channel: "sales",
    supportLevel: "standard",
    priceAmount: 120000,
    currency: "usd",
    interval: "P1Y",
    supportAmount: 0,
    addons: { limit: { seats: 5 } },
    storePlanId: null,
  };
  const Commercial = () => <LicenseCommercial licenseId="lic_1" productId="prod_1" resellerId={null} />;
  const seedAs = (role: Role) => (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client, role);
    client.setQueryData(["licenses", "commercial", "lic_1"], commercial);
  };
  const sales = render(Commercial, { seed: seedAs("sales") });
  assert.match(sales, /1200/);
  assert.match(sales, /seats: \+5/);
  assert.match(sales, /Save commercial terms/);
  const support = render(Commercial, { seed: seedAs("support") });
  assert.match(support, /seats: \+5/);
  assert.doesNotMatch(support, /Save commercial terms/);
});

test("the sales screen edits the purchase rules and the chat channels of Contact sales", () => {
  const html = render(Page, { seed: seedFor("owner") });
  assert.match(html, /Purchase rules/);
  assert.match(html, /App link scheme/);
  assert.match(html, /Most instances per purchase/);
  assert.match(html, /Renewal margin \(days\)/);
  assert.match(html, /Suspend after failed payment \(days\)/);
  assert.match(html, /Chat channels/);
});
