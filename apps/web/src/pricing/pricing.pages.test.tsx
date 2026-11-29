import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render, seedMe, seedVendorMe } from "../infra/testing.tsx";

const { PricingBody } = await import("./pricing.page.tsx");
const { STORE_SETTINGS_KEY } = await import("../sales/sales.queries.ts");
const { PresetsTab } = await import("./pricing.presets.tsx");
const { PricesTab } = await import("./pricing.prices.tsx");
const { AddonsTab } = await import("./pricing.addons.tsx");
const { SupportTab } = await import("./pricing.support.tsx");
const { pricesQuery, addonsQuery, supportLevelsQuery } = await import("./pricing.queries.ts");

const onePageWithMore = (items: unknown[]) => ({
  pages: [{ data: items, nextCursor: "next" }],
  pageParams: [null],
});

function seed(client: QueryClient) {
  seedMe(client, "owner");
  client.setQueryData(pricesQuery("prod_1").queryKey, onePageWithMore([]) as never);
  client.setQueryData(addonsQuery("prod_1").queryKey, onePageWithMore([]) as never);
  client.setQueryData(supportLevelsQuery("prod_1").queryKey, onePageWithMore([]) as never);
}

test("the pricing tables offer Load more while the API has another page", () => {
  for (const Tab of [PricesTab, AddonsTab, SupportTab]) {
    assert.match(
      render(() => <Tab productId="prod_1" currency="usd" />, { seed }),
      /Load more/,
    );
  }
});

function seedReseller(role: "admin" | "viewer") {
  return (client: QueryClient) => {
    seedVendorMe(client, { role, resellerId: "res_1" });
    client.setQueryData([...STORE_SETTINGS_KEY, "prod_1"], { productId: "prod_1", currency: "usd" } as never);
    client.setQueryData(pricesQuery("prod_1").queryKey, onePageWithMore([]) as never);
  };
}

test("a reseller admin sees only the presets and prices tabs on the pricing page", () => {
  const html = render(() => <PricingBody productId="prod_1" />, { seed: seedReseller("admin") });
  assert.match(html, /Presets/);
  assert.match(html, /Prices/);
  assert.doesNotMatch(html, /Add-ons/);
  assert.doesNotMatch(html, /Support/);
  assert.doesNotMatch(html, /Models and periods/);
});

test("a vendor member keeps every pricing tab", () => {
  const html = render(() => <PricingBody productId="prod_1" />, {
    seed: (client) => {
      seedMe(client, "owner");
      client.setQueryData([...STORE_SETTINGS_KEY, "prod_1"], { productId: "prod_1", currency: "usd" } as never);
    },
  });
  for (const label of ["Add-ons", "Support", "Models and periods"]) {
    assert.match(html, new RegExp(label));
  }
});

test("a reseller admin can add a price and a preset, a reseller viewer cannot", () => {
  for (const Tab of [PricesTab, PresetsTab]) {
    const admin = render(() => <Tab productId="prod_1" currency="usd" />, { seed: seedReseller("admin") });
    assert.match(admin, /Add a (price|preset)/);
    const viewer = render(() => <Tab productId="prod_1" currency="usd" />, { seed: seedReseller("viewer") });
    assert.doesNotMatch(viewer, /Add a (price|preset)/);
  }
});
