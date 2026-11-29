import { beforeAll, beforeEach, expect, test } from "bun:test";
import { makeAddon, makeSupportLevel } from "@marquekey/db/testing/store-pricing.factory";
import { STORE_MODE_HEADER } from "../infra/host-routing.ts";
import { reachVendorSmtp, resellerShops } from "../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";

const harness = useHarness("store_reseller");
const { vendor, partner } = resellerShops(harness);

beforeAll(() => {
  reachVendorSmtp(harness);
});

beforeEach(() => {
  harness.deps.stripe = new FakeStripe();
});

const onHost = (host: string, method: string, path: string, body?: unknown) =>
  harness.request(null, method, `http://${host}${path}`, body, {
    headers: { origin: `http://${host}`, [STORE_MODE_HEADER]: "test" },
  });

interface Catalog {
  addons: { id: string }[];
  supportLevels: { slug: string; monthlyAmount: number }[];
}

test("the store of a reseller neither offers nor quotes the add-ons and paid support of the vendor", async () => {
  const setup = await vendor();
  const globex = await partner(setup);
  const addon = await makeAddon(setup.ctx, { kind: "limit", limitKey: "seats", unitMonthly: 300, unitOnce: null });
  await makeSupportLevel(setup.ctx, { key: "community", rank: 0 });
  await makeSupportLevel(setup.ctx, { key: "gold", rank: 1, monthlyAmount: 4900 });
  const catalogOf = async (host: string) =>
    (await onHost(host, "GET", `/v1/store/${globex.slug}/catalog`)).json as Catalog;
  const vendorCatalog = await catalogOf(setup.storeHost);
  expect(vendorCatalog.addons.map((row) => row.id)).toEqual([addon.id]);
  expect(vendorCatalog.supportLevels.map((row) => row.slug)).toEqual(["community", "gold"]);
  const resellerCatalog = await catalogOf(globex.host);
  expect(resellerCatalog.addons).toEqual([]);
  expect(resellerCatalog.supportLevels.map((row) => [row.slug, row.monthlyAmount])).toEqual([["community", 0]]);
  const base = { storePlanId: globex.storePlanId, interval: "P1M", instances: 1, addons: [] };
  const plain = await onHost(globex.host, "POST", `/v1/store/${globex.slug}/quote`, base);
  expect([plain.status, plain.status === 200 ? "" : plain.text]).toEqual([200, ""]);
  const withAddon = await onHost(globex.host, "POST", `/v1/store/${globex.slug}/quote`, {
    ...base,
    addons: [{ addonId: addon.id, units: 2 }],
  });
  expect(withAddon.json).toMatchObject({ code: "invalid_addon" });
  const withSupport = await onHost(globex.host, "POST", `/v1/store/${globex.slug}/quote`, {
    ...base,
    supportLevel: "gold",
  });
  expect(withSupport.json).toMatchObject({ code: "invalid_addon" });
});
