import { beforeAll, beforeEach, expect, test } from "bun:test";
import { reachVendorSmtp, resellerShops } from "../../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { useHarness } from "../../infra/testing.ts";

const harness = useHarness("reseller_catalog");
const { vendor, partner } = resellerShops(harness);

beforeAll(() => {
  reachVendorSmtp(harness);
});

beforeEach(() => {
  harness.deps.stripe = new FakeStripe();
});

interface Catalog {
  product: { id: string; slug: string };
  features: { code: string }[];
  limits: { code: string; max: number | null }[];
  maxActivations: number | null;
}

test("a reseller reads the product it resells with the features and limits of its ceiling; the vendor has none", async () => {
  const setup = await vendor();
  const globex = await partner(setup);
  const features = await harness.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/features`);
  const sellable = (features.json as { data: { code: string; sellable: boolean }[] }).data
    .filter((feature) => feature.sellable)
    .map((feature) => feature.code)
    .sort();
  const read = await harness.request(globex.admin, "GET", "/v1/reseller-catalog");
  expect([read.status, read.status === 200 ? "" : read.text]).toEqual([200, ""]);
  const catalog = read.json as Catalog;
  expect(catalog.product).toMatchObject({ id: setup.scope.productId, slug: globex.slug });
  expect(catalog.features.map((feature) => feature.code).sort()).toEqual(sellable);
  expect(sellable).toContain("reports");
  expect(catalog.maxActivations).toBe(10);
  expect(catalog.limits.every((limit) => limit.max === null)).toBe(true);
  for (const role of ["reseller_sales", "reseller_viewer"] as const) {
    const member = await harness.request({ ...globex.admin, resellerRole: role }, "GET", "/v1/reseller-catalog");
    expect(member.status).toBe(200);
  }
  const products = await harness.request(globex.admin, "GET", "/v1/products");
  expect(products.status).toBe(403);
  const byVendor = await harness.request(setup.owner, "GET", "/v1/reseller-catalog");
  expect(byVendor.status).toBe(404);
});
