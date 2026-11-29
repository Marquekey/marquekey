import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render } from "../infra/testing.tsx";
import type { StoreAccount, StoreCatalog } from "../infra/types.ts";

const { Page } = await import("./buy.page.tsx");
const { catalogQuery, meQuery } = await import("../infra/queries.ts");

const CATALOG = {
  product: { slug: "acme", name: "Acme Server" },
  mode: "test",
  currency: "usd",
  models: ["plans"],
  checkoutEnabled: true,
  providerCheckoutEnabled: false,
  contactSalesEnabled: true,
  trialsEnabled: false,
  portalEnabled: false,
  instancesMax: 10,
  intervals: [{ interval: "P1M", months: 1, discountPercent: 0 }],
  plans: [
    {
      id: "spl_1",
      slug: "starter",
      name: "Starter",
      description: "",
      contactSalesOnly: false,
      isCalculatorPreset: false,
      features: [],
      limits: [],
      prices: { P1M: 2900 },
      perpetualAmount: null,
      perpetualIncludedInstances: null,
      defaultInterval: "P1M",
      defaultInstances: 1,
      allowsOffline: false,
      offlineMinInterval: null,
      includedSupportLevel: null,
      providerOptions: [],
    },
  ],
  calculator: null,
  addons: [],
  supportLevels: [],
} as unknown as StoreCatalog;

const ACCOUNT: StoreAccount = {
  id: "scu_1",
  email: "ada@example.test",
  name: "Ada",
  locale: "en",
  contacts: [],
  needsProfile: false,
};

function seed(account: StoreAccount | null) {
  return (client: QueryClient) => {
    client.setQueryData(catalogQuery("acme").queryKey, CATALOG);
    client.setQueryData(meQuery.queryKey, account);
  };
}

before(() => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { search: "", pathname: "/acme/buy", assign: () => {} } },
  });
});

after(() => {
  Reflect.deleteProperty(globalThis, "window");
});

test("a signed-in buyer sees who is signed in before paying", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(ACCOUNT) });
  assert.match(html, /Signed in as/);
  assert.match(html, /ada@example\.test/);
  assert.match(html, /Not you\? Use another account/);
  assert.match(html, /Continue to payment/);
});

test("a visitor who is not signed in is asked to sign in and sees no account", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(null) });
  assert.doesNotMatch(html, /Signed in as/);
  assert.match(html, /Sign in to continue/);
});

test("a reseller plan is bought one at a time, without instances, add-ons or support", async () => {
  const { resolveSelection } = await import("./buy.selection.ts");
  const [plan] = CATALOG.plans;
  const catalog = { ...CATALOG, plans: [{ ...plan, kind: "reseller" as const }] } as unknown as StoreCatalog;
  const selection = resolveSelection(catalog, {
    planSlug: plan?.slug ?? "",
    billing: "P1M",
    instances: 4,
    features: [],
    units: {},
    support: "standard",
    offline: true,
  } as never);
  assert.equal(selection.instances, 1);
  assert.equal(selection.addons.length, 0);
  assert.deepEqual(selection.supportLevels, []);
  assert.equal(selection.body?.offline, false);
  assert.equal(selection.body && "supportLevel" in selection.body, false);
});

test("with no plan on sale the page says so and offers contact instead of a summary that never loads", () => {
  const empty = { ...CATALOG, plans: [] } as unknown as StoreCatalog;
  const html = render(Page, {
    params: { slug: "acme" },
    seed: (client) => {
      client.setQueryData(catalogQuery("acme").queryKey, empty);
      client.setQueryData(meQuery.queryKey, ACCOUNT);
    },
  });
  assert.match(html, /No plans are on sale yet/);
  assert.doesNotMatch(html, /Loading/);
  assert.doesNotMatch(html, /Continue to payment/);
});

test("an upgrade from the portal or an instance never offers a reseller plan", () => {
  const [plan] = CATALOG.plans;
  const catalog = {
    ...CATALOG,
    plans: [plan, { ...plan, id: "spl_r", slug: "resale", name: "Resale", kind: "reseller" }],
  } as unknown as StoreCatalog;
  const original = window.location.search;
  try {
    for (const search of ["?license=lic_1&plan=resale", "?instance=abc&plan=resale"]) {
      window.location.search = search;
      const html = render(Page, {
        params: { slug: "acme" },
        seed: (client) => {
          client.setQueryData(catalogQuery("acme").queryKey, catalog);
          client.setQueryData(meQuery.queryKey, ACCOUNT);
        },
      });
      assert.doesNotMatch(html, /Resale/);
      assert.match(html, /Starter/);
    }
  } finally {
    window.location.search = original;
  }
});

test("the summary of a resale plan is per month without instances, and no selection shows no total", async () => {
  const { QuoteSummary } = await import("./buy.summary.tsx");
  const quote = {
    data: { kind: "subscription", currency: "usd", amount: 4900, perInstance: 4900 },
    isError: false,
    isFetching: false,
  } as never;
  const catalog = CATALOG as unknown as StoreCatalog;
  const summary = (isResale: boolean, hasSelection = true) =>
    render(() => (
      <QuoteSummary
        quote={quote}
        catalog={catalog}
        planName="Partner"
        instances={1}
        billing="P1M"
        isResale={isResale}
        hasSelection={hasSelection}
      />
    ));
  const resale = summary(true);
  assert.match(resale, /per month/);
  assert.doesNotMatch(resale, /per instance/);
  assert.doesNotMatch(resale, /Instances/);
  assert.match(summary(false), /per instance, per month/);
  assert.equal(summary(false, false), "");
});

test("a closed checkout names the tab after its heading", async () => {
  const closed = { ...CATALOG, checkoutEnabled: false } as unknown as StoreCatalog;
  const html = render(Page, {
    params: { slug: "acme" },
    seed: (client) => {
      client.setQueryData(catalogQuery("acme").queryKey, closed);
      client.setQueryData(meQuery.queryKey, ACCOUNT);
    },
  });
  assert.match(html, /<title>Buying online is not available<\/title>/);
});
