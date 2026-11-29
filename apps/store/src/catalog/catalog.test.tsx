import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";
import type { StoreCatalog } from "../infra/types.ts";

const { Page } = await import("./catalog.page.tsx");
const { catalogQuery, brandQuery, linksQuery } = await import("../infra/queries.ts");
const { Unavailable } = await import("../infra/unavailable.tsx");
const { ApiError } = await import("@marquekey/ui/api-error.ts");

const CATALOG: StoreCatalog = {
  product: { slug: "acme", name: "Acme Server" },
  mode: "test",
  currency: "usd",
  models: ["plans", "calculator"],
  checkoutEnabled: true,
  providerCheckoutEnabled: false,
  contactSalesEnabled: true,
  trialsEnabled: false,
  portalEnabled: false,
  instancesMax: 10,
  intervals: [
    { interval: "P1M", months: 1, discountPercent: 0 },
    { interval: "P1Y", months: 12, discountPercent: 20 },
  ],
  plans: [
    {
      id: "spl_1",
      slug: "starter",
      kind: "license",
      name: "Starter",
      description: "For one team.",
      contactSalesOnly: false,
      isCalculatorPreset: false,
      features: [{ code: "reports", label: "Reports" }],
      limits: [{ code: "seats", label: "Seats", unit: null, value: 5 }],
      prices: { P1M: 2900, P1Y: 2320 },
      perpetualAmount: 99_000,
      perpetualIncludedInstances: 1,
      defaultInterval: "P1Y",
      defaultInstances: 1,
      allowsOffline: false,
      offlineMinInterval: null,
      includedSupportLevel: null,
      providerOptions: [],
    },
    {
      id: "spl_2",
      slug: "enterprise",
      kind: "license",
      name: "Enterprise",
      description: "",
      contactSalesOnly: true,
      isCalculatorPreset: false,
      features: [],
      limits: [],
      prices: {},
      perpetualAmount: null,
      perpetualIncludedInstances: null,
      defaultInterval: null,
      defaultInstances: 1,
      allowsOffline: false,
      offlineMinInterval: null,
      includedSupportLevel: null,
      providerOptions: [],
    },
  ],
  calculator: { features: [{ code: "reports", label: "Reports", monthlyAmount: 1500 }], allFeaturesMonthly: null },
  addons: [],
  supportLevels: [],
};

function seed(catalog: StoreCatalog, texts: Record<string, string> = {}) {
  return (client: import("@tanstack/react-query").QueryClient) => {
    client.setQueryData(catalogQuery("acme").queryKey, catalog);
    client.setQueryData(brandQuery.queryKey, {
      configured: true,
      name: "Acme",
      supportEmail: "help@acme.test",
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      legalName: null,
      assets: { logoLight: null, logoDark: null, favicon: null },
      texts,
      poweredBy: null,
    });
  };
}

test("fixed price plans show the yearly price, the one-time option and Build your own", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.match(html, /Starter/);
  assert.match(html, /\$23\.20/);
  assert.match(html, /\$990\.00/);
  assert.match(html, /Build your own/);
  assert.match(html, /5 Seats/);
  assert.match(html, /Save 20%/);
});

test("the chosen period is marked and the price shows the billed total and the discount", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.match(html, /checked=""[^>]*\/>Yearly|bg-primary[^"]*"[^>]*><input[^>]*checked/);
  assert.match(html, /Billed yearly: \$278\.40 per instance/);
  assert.match(html, /<s [^>]*>\$29\.00<\/s>/);
  assert.match(html, /Save 20%/);
});

test("only the selected period uses the primary tokens", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.equal(html.match(/bg-primary text-primary-foreground/g)?.length, 1);
  assert.doesNotMatch(html, /bg-card text-foreground shadow-xs/);
});

test("every period states what is billed", () => {
  const [first] = CATALOG.plans;
  assert.ok(first);
  const withIntervals = (intervals: StoreCatalog["intervals"]): StoreCatalog => ({
    ...CATALOG,
    intervals,
    plans: [{ ...first, prices: { P1M: 2900, P3M: 2755 } }],
  });
  const year = { interval: "P1Y" as const, months: 12, discountPercent: 20 };
  const month = { interval: "P1M" as const, months: 1, discountPercent: 0 };
  const quarter = { interval: "P3M" as const, months: 3, discountPercent: 5 };
  const monthly = render(Page, { params: { slug: "acme" }, seed: seed(withIntervals([year, month])) });
  assert.match(monthly, /Billed monthly: \$29\.00 per instance/);
  assert.doesNotMatch(monthly, /<s /);
  const quarterly = render(Page, { params: { slug: "acme" }, seed: seed(withIntervals([month, quarter])) });
  assert.match(quarterly, /Billed every 3 months: \$82\.65 per instance/);
  assert.match(quarterly, /Save 5%/);
});

test("a contact sales only plan shows no price and opens the contact form", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.match(html, /Custom pricing/);
  assert.match(html, /href="\/\$slug\/contact"/);
});

test("with the contact form off a contact sales only plan falls back to the brand contact", () => {
  const html = render(Page, {
    params: { slug: "acme" },
    seed: seed({ ...CATALOG, contactSalesEnabled: false }),
  });
  assert.match(html, /href="mailto:help@acme\.test"/);
  assert.doesNotMatch(html, /\/\$slug\/contact/);
});

test("without checkout every plan asks to contact sales and there is no Build your own", () => {
  const html = render(Page, {
    params: { slug: "acme" },
    seed: seed({ ...CATALOG, checkoutEnabled: false }),
  });
  assert.doesNotMatch(html, /Choose plan/);
  assert.doesNotMatch(html, /Build your own/);
  assert.match(html, /Contact sales/);
});

test("a closed store shows the unavailable page with the brand contact", () => {
  const html = render(() => <Unavailable error={new ApiError(404, { code: "store_disabled" })} />, {
    seed: seed(CATALOG),
  });
  assert.match(html, /The store is closed right now/);
  assert.match(html, /mailto:help@acme\.test/);
  assert.doesNotMatch(html, /marquekey/i);
});

test("an unknown store shows the not found page", () => {
  const html = render(() => <Unavailable error={new ApiError(404, { code: "not_found" })} />);
  assert.match(html, /We could not find this page/);
});

test("the texts of the vendor replace the headline, the subtitle and the closed message", () => {
  const texts = {
    "store.headline": "Licenses for teams",
    "store.subtitle": "Pick a plan",
    "store.closed": "Back soon",
  };
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG, texts) });
  assert.match(html, /Licenses for teams/);
  assert.match(html, /Pick a plan/);
  assert.doesNotMatch(html, /Choose how many instances/);
  const closed = render(() => <Unavailable error={new ApiError(404, { code: "store_disabled" })} />, {
    seed: seed(CATALOG, texts),
  });
  assert.match(closed, /Back soon/);
});

test("the closed store page offers Contact sales when the product has it and the support contact", () => {
  const html = render(() => <Unavailable error={new ApiError(404, { code: "store_disabled" })} />, {
    params: { slug: "acme" },
    seed: (client) => {
      client.setQueryData(linksQuery("acme").queryKey, {
        storeUrl: null,
        portalUrl: null,
        salesContactUrl: "https://shop.example.test/acme/contact",
        supportUrl: null,
      });
      client.setQueryData(brandQuery.queryKey, {
        configured: true,
        name: "Acme",
        supportEmail: "help@acme.test",
        supportUrl: null,
        termsUrl: null,
        privacyUrl: null,
        legalName: null,
        assets: { logoLight: null, logoDark: null, favicon: null },
        texts: {},
        poweredBy: null,
      });
    },
  });
  assert.match(html, /The store is closed right now/);
  assert.match(html, /href="https:\/\/shop\.example\.test\/acme\/contact"/);
  assert.match(html, /mailto:help@acme\.test/);
});

const PROVIDER_CATALOG: StoreCatalog = (() => {
  const [subscription, sales] = CATALOG.plans;
  assert.ok(subscription && sales);
  return {
    ...CATALOG,
    checkoutEnabled: false,
    providerCheckoutEnabled: true,
    calculator: null,
    intervals: [{ interval: "P1M", months: 1, discountPercent: 0 }],
    plans: [
      {
        ...subscription,
        providerOptions: [{ mappingId: "ppm_sub", interval: "P1M", perpetual: false, instances: 1 }],
      },
      {
        ...subscription,
        id: "spl_3",
        slug: "forever",
        name: "Forever",
        prices: {},
        perpetualAmount: 99_000,
        providerOptions: [{ mappingId: "ppm_once", interval: null, perpetual: true, instances: 1 }],
      },
      { ...subscription, id: "spl_4", slug: "unmapped", name: "Unmapped", providerOptions: [] },
      sales,
    ],
  };
})();

test("with the Stripe checkout off a mapped plan shows Buy, one of each kind, and the rest fall back to contact", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(PROVIDER_CATALOG) });
  assert.equal(html.match(/<button[^>]*>[^<]*(?:<[^>]+>)*Buy<\/button>/g)?.length ?? 0, 2);
  assert.match(html, /aria-label="Buy Starter"/);
  assert.match(html, /aria-label="Buy Forever"/);
  assert.doesNotMatch(html, /aria-label="Buy Unmapped"/);
  assert.doesNotMatch(html, /href="\/\$slug\/buy"/);
  assert.doesNotMatch(html, /Build your own/);
});

test("a plan without an option for the chosen period or kind offers contact sales instead of Buy", () => {
  const [first] = PROVIDER_CATALOG.plans;
  assert.ok(first);
  const yearly = {
    ...PROVIDER_CATALOG,
    plans: [
      { ...first, providerOptions: [{ mappingId: "ppm_y", interval: "P1Y" as const, perpetual: false, instances: 1 }] },
    ],
  };
  const html = render(Page, { params: { slug: "acme" }, seed: seed(yearly) });
  assert.doesNotMatch(html, /aria-label="Buy Starter"/);
  assert.match(html, /Contact sales/);
});

test("with the Stripe checkout on the provider options are ignored", () => {
  const html = render(Page, {
    params: { slug: "acme" },
    seed: seed({ ...PROVIDER_CATALOG, checkoutEnabled: true }),
  });
  assert.doesNotMatch(html, /aria-label="Buy /);
  assert.match(html, /Choose plan/);
});

test("a reseller plan card names its action as it reads and prices the right, not instances", () => {
  const [plan] = CATALOG.plans;
  const catalog = {
    ...CATALOG,
    plans: [{ ...plan, id: "spl_r", slug: "resale", name: "Resale", kind: "reseller", perpetualAmount: null }],
  } as unknown as StoreCatalog;
  const html = render(Page, { params: { slug: "acme" }, seed: seed(catalog) });
  assert.match(html, /aria-label="Become a reseller: Resale"/);
  assert.doesNotMatch(html, /per instance/);
});
