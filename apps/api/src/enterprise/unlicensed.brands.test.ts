import { afterEach, expect, test } from "bun:test";
import { brandDomains, brands } from "@marquekey/db/brands";
import { brandAssignments } from "@marquekey/db/enterprise/brands";
import { productHosts } from "@marquekey/db/product-hosts";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { DEFAULT_COLORS } from "../brand/brand.palette.ts";
import { FIXED_NOW, type Request, type TestPrincipal, useHarness } from "../infra/testing.ts";
import {
  endCustomer,
  expectLimitReached,
  expectNotLicensed,
  unlicensedLab,
  withinSeconds,
} from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_brands");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-brands");
let counter = 0;

afterEach(lab.reset);

const owner = (vendorId: string): TestPrincipal => ({ vendorId, mode: "live", resellerId: null });

async function newBrand(principal: TestPrincipal, name: string, request: Request = harness.request) {
  const created = await request(principal, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

async function newProduct(principal: TestPrincipal, host: string) {
  counter += 1;
  const created = await harness.request({ ...principal, mode: "test" }, "POST", "/v1/products", {
    slug: `unl-brand-${counter}`,
    name: `Unl ${counter}`,
  });
  expect(created.status).toBe(201);
  const productId = (created.json as { id: string }).id;
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId: principal.vendorId,
    productId,
    mode: null,
    host,
    source: "installer",
    verificationToken: `t-${host}`,
    verifiedAt: FIXED_NOW,
  });
  return { productId, host };
}

async function nameAt(host: string, request: Request, query = "") {
  const response = await request(null, "GET", `http://${host}/v1/public/brand${query}`);
  expect(response.status).toBe(200);
  return (response.json as { name: string }).name;
}

async function world() {
  const vendorId = fixtureId(random, "ven_");
  const principal = owner(vendorId);
  const alpha = await newBrand(principal, "Alpha");
  const beta = await newBrand(principal, "Beta");
  const gamma = await newBrand(principal, "Gamma");
  const slugId = vendorId.toLowerCase().replace("_", "-");
  const first = await newProduct(principal, `one-${slugId}.unl.example`);
  const second = await newProduct(principal, `two-${slugId}.unl.example`);
  const put = (productId: string, assignments: unknown) =>
    harness.request(principal, "PUT", `/v1/products/${productId}/brand-assignments`, { assignments });
  expect((await put(first.productId, [{ locale: "es", brandId: gamma }])).status).toBe(200);
  expect((await put(second.productId, [{ locale: null, brandId: beta }])).status).toBe(200);
  const domainHost = `brand-${slugId}.unl.example`;
  await harness.db.insert(brandDomains).values({
    id: fixtureId(random, "bdom_"),
    vendorId,
    brandId: gamma,
    host: domainHost,
    purpose: "store",
    source: "dns",
    verificationToken: `t-${domainHost}`,
    verifiedAt: FIXED_NOW,
    status: "verified",
  });
  return { vendorId, principal, alpha, beta, gamma, first, second, domainHost };
}

const rows = async (vendorId: string) => ({
  brands: (await harness.db.select().from(brands).where(eq(brands.vendorId, vendorId))).length,
  assignments: (await harness.db.select().from(brandAssignments).where(eq(brandAssignments.vendorId, vendorId))).length,
  domains: (await harness.db.select().from(brandDomains).where(eq(brandDomains.vendorId, vendorId))).length,
});

test("products assigned to another brand show the default brand without brands.multiple", async () => {
  const { first, second, vendorId } = await world();
  expect(await nameAt(second.host, harness.request)).toBe("Beta");
  const before = await rows(vendorId);
  const { app } = await lab.lock();
  expect(await nameAt(second.host, app.request)).toBe("Alpha");
  expect(await nameAt(first.host, app.request, "?locale=es")).toBe("Alpha");
  expect(await rows(vendorId)).toEqual(before);
});

test("domains of other brands of the vendor keep serving with the default brand", async () => {
  const { domainHost, second, vendorId } = await world();
  expect(await nameAt(domainHost, harness.request)).toBe("Gamma");
  const { app } = await lab.lock();
  expect(await nameAt(domainHost, app.request)).toBe("Alpha");
  expect(await nameAt(domainHost, app.request, `?product=${second.productId}`)).toBe("Alpha");
  const store = await app.request(null, "GET", `http://${domainHost}/v1/public/brand`);
  expect(store.status).toBe(200);
  expect((await rows(vendorId)).domains).toBe(1);
});

test("creating brands and assignments answers 403 and the existing ones are kept", async () => {
  const { principal, alpha, second, vendorId } = await world();
  const before = await rows(vendorId);
  const { app } = await lab.lock();
  expectNotLicensed(
    await app.request(principal, "POST", "/v1/brands", { name: "Delta", colors: DEFAULT_COLORS }),
    "brands.multiple",
  );
  expectNotLicensed(
    await app.request(principal, "PUT", `/v1/products/${second.productId}/brand-assignments`, {
      assignments: [{ locale: null, brandId: alpha }],
    }),
    "brands.multiple",
  );
  expect(await rows(vendorId)).toEqual(before);
  expect(before).toEqual({ brands: 3, assignments: 2, domains: 1 });
});

test("the stored assignments can still be read without brands.multiple", async () => {
  const { principal, beta, second } = await world();
  const { app } = await lab.lock();
  const listed = await app.request(principal, "GET", `/v1/products/${second.productId}/brand-assignments`);
  expect(listed.status).toBe(200);
  expect(listed.json).toEqual({ data: [{ locale: null, brandId: beta }] });
});

test("an end customer instance keeps refreshing while the extra brands are off", async () => {
  const licensed = await fixtures.licensed();
  const customer = endCustomer(harness, licensed);
  await customer.activate();
  const { app } = await lab.lock();
  await customer.refresh(app.request);
});

test("the brands limit counts the brands besides the default one: up to the limit, one more is 409, two concurrent at the last place leave one and a lower limit deletes nothing", async () => {
  const locked = await lab.lock();
  await lab.install(locked, { features: ["brands.multiple"], limits: { brands: 2 } });
  const principal = owner(fixtureId(random, "ven_"));
  await newBrand(principal, "Default", locked.app.request);
  await newBrand(principal, "One", locked.app.request);
  const results = await Promise.all(
    ["Two", "Three"].map((name) =>
      locked.app.request(principal, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS }),
    ),
  );
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  const reached = results.find((result) => result.status === 409) ?? { status: 0, json: null };
  expectLimitReached(reached);
  expect(reached.json).toMatchObject({ limitKey: "brands", limit: 2, used: 2 });
  expectLimitReached(
    await locked.app.request(principal, "POST", "/v1/brands", { name: "Four", colors: DEFAULT_COLORS }),
  );
  const before = await rows(principal.vendorId);
  expect(before.brands).toBe(3);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["brands.multiple"], limits: { brands: 1 } });
  expect(await rows(principal.vendorId)).toEqual(before);
  expectLimitReached(
    await locked.app.request(principal, "POST", "/v1/brands", { name: "Five", colors: DEFAULT_COLORS }),
  );
});

test("concurrent brand creations on a small pool never stall it nor answer 500", async () => {
  await lab.onSmallPool(2, async (locked) => {
    await lab.install(locked, { features: ["brands.multiple"], limits: { brands: 2 } });
    const principal = owner(fixtureId(random, "ven_"));
    await newBrand(principal, "Default", locked.app.request);
    const results = await withinSeconds(
      10,
      Promise.all(
        ["A", "B", "C", "D"].map((name) =>
          locked.app.request(principal, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS }),
        ),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 201, 409, 409]);
    expect((await rows(principal.vendorId)).brands).toBe(3);
  });
});
