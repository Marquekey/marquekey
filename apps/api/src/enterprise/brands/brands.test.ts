import { afterEach, expect, test } from "bun:test";
import { brandDomains, brands } from "@marquekey/db/brands";
import { brandAssignments } from "@marquekey/db/enterprise/brands";
import { instanceLicense } from "@marquekey/db/instance";
import { productHosts } from "@marquekey/db/product-hosts";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { DEFAULT_COLORS } from "../../brand/brand.palette.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";

const harness = useHarness("brands_multiple");
const random = seededRandom("brands-multiple");
let counter = 0;

const issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.splice(0).map((issuer) => issuer.close()));
  await harness.db.delete(instanceLicense);
});

function owner(vendorId: string, extra: Partial<TestPrincipal> = {}): TestPrincipal {
  return { vendorId, mode: "live", resellerId: null, ...extra };
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return { issuer, deps, app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

async function newBrand(principal: TestPrincipal, name: string, as: { request: typeof harness.request } = harness) {
  const created = await as.request(principal, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

async function newProduct(principal: TestPrincipal, host: string) {
  const slug = `multi-${counter++}`;
  const created = await harness.request({ ...principal, mode: "test" }, "POST", "/v1/products", {
    slug,
    name: slug,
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
  return { productId, slug, host };
}

async function nameAt(host: string, query = "", request = harness.request) {
  const response = await request(null, "GET", `http://${host}/v1/public/brand${query}`);
  expect(response.status).toBe(200);
  return (response.json as { name: string }).name;
}

async function twoProductsTwoBrands() {
  const vendorId = fixtureId(random, "ven_");
  const principal = owner(vendorId);
  const alpha = await newBrand(principal, "Alpha");
  const beta = await newBrand(principal, "Beta");
  const gamma = await newBrand(principal, "Gamma");
  const first = await newProduct(principal, `one-${vendorId.toLowerCase().replace("_", "-")}.multi.example`);
  const second = await newProduct(principal, `two-${vendorId.toLowerCase().replace("_", "-")}.multi.example`);
  const put = (productId: string, assignments: unknown) =>
    harness.request(principal, "PUT", `/v1/products/${productId}/brand-assignments`, { assignments });
  expect((await put(first.productId, [{ locale: "es", brandId: gamma }])).status).toBe(200);
  expect((await put(second.productId, [{ locale: null, brandId: beta }])).status).toBe(200);
  return { vendorId, principal, alpha, beta, gamma, first, second, put };
}

test("two products with two brands in two hosts, the locale and the host brand take precedence", async () => {
  const { vendorId, principal, alpha, gamma, first, second } = await twoProductsTwoBrands();
  expect(await nameAt(first.host)).toBe("Alpha");
  expect(await nameAt(second.host)).toBe("Beta");
  expect(await nameAt(first.host, "?locale=es")).toBe("Gamma");
  expect(await nameAt(first.host, "?locale=en")).toBe("Alpha");
  const domainHost = `brand-${vendorId.toLowerCase().replace("_", "-")}.multi.example`;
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
  expect(await nameAt(domainHost)).toBe("Gamma");
  expect(await nameAt(domainHost, `?product=${second.slug}`)).toBe("Gamma");
  const listed = await harness.request(principal, "GET", `/v1/products/${second.productId}/brand-assignments`);
  expect(listed.json).toEqual({ data: [{ locale: null, brandId: expect.any(String) }] });
  expect(alpha).not.toBe(gamma);
});

test("the logo of an assigned brand is served for its product and the url carries the brand", async () => {
  const { principal, beta, second } = await twoProductsTwoBrands();
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#1d4ed8"/></svg>',
  ).toString("base64");
  expect((await harness.request(principal, "PUT", `/v1/brands/${beta}/assets/logo_light`, { data: svg })).status).toBe(
    200,
  );
  const pub = await harness.request(null, "GET", `http://${second.host}/v1/public/brand`);
  expect(pub.json).toMatchObject({ name: "Beta", assets: { logoLight: "/brand/assets/logo-light" } });
  const logo = await harness.request(null, "GET", `http://${second.host}/brand/assets/logo-light`);
  expect(logo.status).toBe(200);
});

test("without the license every host serves the default brand and nothing is deleted", async () => {
  const { vendorId, principal, alpha, first, second } = await twoProductsTwoBrands();
  const domainHost = `locked-${vendorId.toLowerCase().replace("_", "-")}.multi.example`;
  await harness.db.insert(brandDomains).values({
    id: fixtureId(random, "bdom_"),
    vendorId,
    brandId:
      (await harness.db.select({ id: brands.id }).from(brands).where(eq(brands.vendorId, vendorId)))[1]?.id ?? "",
    host: domainHost,
    purpose: "store",
    source: "dns",
    verificationToken: `t-${domainHost}`,
    verifiedAt: FIXED_NOW,
    status: "verified",
  });
  const { app } = await lockedApp();
  expect(await nameAt(first.host, "?locale=es", app.request)).toBe("Alpha");
  expect(await nameAt(second.host, "", app.request)).toBe("Alpha");
  expect(await nameAt(domainHost, "", app.request)).toBe("Alpha");
  const list = await app.request(principal, "GET", `/v1/products/${second.productId}/brand-assignments`);
  expect(list.status).toBe(200);
  const put = await app.request(principal, "PUT", `/v1/products/${second.productId}/brand-assignments`, {
    assignments: [{ locale: null, brandId: alpha }],
  });
  expect(put.status).toBe(403);
  const extra = await app.request(principal, "POST", "/v1/brands", { name: "Delta", colors: DEFAULT_COLORS });
  expect(extra.status).toBe(403);
  expect(extra.json).toMatchObject({ code: "feature_not_licensed", capability: "brands.multiple" });
  expect(await harness.db.select().from(brands).where(eq(brands.vendorId, vendorId))).toHaveLength(3);
  expect(await harness.db.select().from(brandAssignments).where(eq(brandAssignments.vendorId, vendorId))).toHaveLength(
    2,
  );
});

test("a licensed limit counts the brands besides the default, stops the next one with 409 and two concurrent creations in the last place leave one", async () => {
  const { issuer, app } = await lockedApp();
  const operator: TestPrincipal = {
    vendorId: fixtureId(random, "ven_"),
    mode: "test",
    resellerId: null,
    isOperator: true,
  };
  const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
    licenseKey: "mk_lic_live_correct-horse-battery-staple",
  });
  const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
    features: ["brands.multiple"],
    limits: { brands: 2 },
  });
  expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  const principal = owner(fixtureId(random, "ven_"));
  await newBrand(principal, "Default", app);
  await newBrand(principal, "One", app);
  const results = await Promise.all(
    ["Two", "Three"].map((name) => app.request(principal, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS })),
  );
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expect(results.find((result) => result.status === 409)?.json).toMatchObject({ code: "marquekey_limit_reached" });
  const again = await app.request(principal, "POST", "/v1/brands", { name: "Four", colors: DEFAULT_COLORS });
  expect(again.status).toBe(409);
  expect(await harness.db.select().from(brands).where(eq(brands.vendorId, principal.vendorId))).toHaveLength(3);
});

test("assignments reject brands of other vendors or resellers, repeated locales and roles without brands access", async () => {
  const { principal, alpha, second, put } = await twoProductsTwoBrands();
  const stranger = owner(fixtureId(random, "ven_"));
  const foreign = await newBrand(stranger, "Foreign");
  expect((await put(second.productId, [{ locale: null, brandId: foreign }])).status).toBe(404);
  expect(
    (
      await put(second.productId, [
        { locale: "es", brandId: alpha },
        { locale: "es", brandId: alpha },
      ])
    ).status,
  ).toBe(400);
  expect((await put(second.productId, [{ locale: "xx", brandId: alpha }])).status).toBe(400);
  const missingProduct = await harness.request(principal, "PUT", "/v1/products/prod_missing/brand-assignments", {
    assignments: [],
  });
  expect(missingProduct.status).toBe(404);
  const otherVendor = await harness.request(stranger, "GET", `/v1/products/${second.productId}/brand-assignments`);
  expect(otherVendor.status).toBe(404);
  expect(
    (
      await harness.request(
        owner(principal.vendorId, { role: "sales" }),
        "GET",
        `/v1/products/${second.productId}/brand-assignments`,
      )
    ).status,
  ).toBe(403);
  const cleared = await put(second.productId, []);
  expect(cleared.json).toEqual({ data: [] });
});
