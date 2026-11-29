import { afterEach, expect, test } from "bun:test";
import {
  distributionBrandSchemas,
  distributionBrands,
  distributionBrandVersions,
  distributionIssuers,
} from "@marquekey/db/enterprise/distribution";
import { BRAND_TYP } from "@marquekey/format/schemas";
import { parseBundle } from "@marquekey/format/sign";
import { readBrandDocument, readDistributionCertificate } from "@marquekey/root-signing";
import { count, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { type Setup, withRoot } from "../trust/testing/trust.fixtures.ts";
import { expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_distribution");
const lab = unlicensedLab(harness);

afterEach(lab.reset);

const SCHEMA = {
  type: "object",
  required: ["productName"],
  additionalProperties: false,
  properties: { productName: { type: "string", minLength: 1 } },
};
const BRAND = { productName: "Example Platform" };

async function signedWorld() {
  const setup = await withRoot(harness);
  const productId = setup.scope.productId;
  expect(
    (await harness.request(setup.owner, "POST", "/v1/distribution/schemas", { productId, schema: SCHEMA })).status,
  ).toBe(201);
  const issuer = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", { productId });
  expect(issuer.status, issuer.text).toBe(201);
  const created = await harness.request(setup.owner, "POST", "/v1/distribution/brands", {
    productId,
    name: "Example",
    brand: BRAND,
  });
  expect(created.status, created.text).toBe(201);
  const brandId = (created.json as { id: string }).id;
  const signed = await harness.request(setup.owner, "POST", `/v1/distribution/brands/${brandId}/sign`, {});
  expect(signed.status, signed.text).toBe(200);
  return {
    setup,
    brandId,
    kid: (issuer.json as { kid: string }).kid,
    bundle: (signed.json as { bundle: string }).bundle,
  };
}

const counts = async (setup: Setup) => {
  const vendorId = setup.scope.vendorId;
  const one = async (
    table:
      | typeof distributionBrands
      | typeof distributionBrandSchemas
      | typeof distributionBrandVersions
      | typeof distributionIssuers,
  ) => (await harness.db.select({ n: count() }).from(table).where(eq(table.vendorId, vendorId)))[0]?.n ?? 0;
  return {
    brands: await one(distributionBrands),
    schemas: await one(distributionBrandSchemas),
    versions: await one(distributionBrandVersions),
    issuers: await one(distributionIssuers),
  };
};

test("brands already signed keep verifying in the installed product without resellers.brands", async () => {
  const { setup, bundle, brandId, kid } = await signedWorld();
  const locked = await lab.lock();
  const downloaded = await locked.app.request(setup.owner, "GET", `/v1/distribution/brands/${brandId}/bundle`);
  expect(downloaded.status).toBe(200);
  expect(downloaded.text).toContain(bundle);
  const parts = parseBundle(bundle, BRAND_TYP);
  const certificate = await readDistributionCertificate(parts.certificate, {
    product: setup.scope.productId,
    publicKey: setup.publicKey,
  });
  const claims = await readBrandDocument(parts.leaf, { jwk: certificate.cnf.jwk });
  expect(claims).toMatchObject({ iss: kid, sub: brandId, brand: BRAND });
});

test("creating, editing and signing brands, creating issuers and changing the schema answer 403", async () => {
  const { setup, brandId } = await signedWorld();
  const locked = await lab.lock();
  const before = await counts(setup);
  const productId = setup.scope.productId;
  const writes: [string, string, unknown][] = [
    ["POST", "/v1/distribution/issuers", { productId }],
    ["POST", "/v1/distribution/schemas", { productId, schema: SCHEMA }],
    ["POST", "/v1/distribution/brands", { productId, name: "New", brand: BRAND }],
    ["PATCH", `/v1/distribution/brands/${brandId}`, { name: "Locked" }],
    ["POST", `/v1/distribution/brands/${brandId}/sign`, {}],
    ["POST", `/v1/distribution/brands/${brandId}/restore/1`, undefined],
  ];
  for (const [method, path, body] of writes) {
    const refused = await locked.app.request(setup.owner, method, path, body);
    expect([method, path, refused.status]).toEqual([method, path, 403]);
    expectNotLicensed(refused, "resellers.brands");
  }
  expect(await counts(setup)).toEqual(before);
});

test("downloading the bundle of an already signed version and reading stay allowed without resellers.brands", async () => {
  const { setup, brandId } = await signedWorld();
  const locked = await lab.lock();
  const productId = setup.scope.productId;
  const reads = [
    `/v1/distribution/issuers?productId=${productId}`,
    `/v1/distribution/schemas?productId=${productId}`,
    "/v1/distribution/brands",
    `/v1/distribution/brands/${brandId}`,
    `/v1/distribution/brands/${brandId}/versions`,
    `/v1/distribution/brands/${brandId}/bundle`,
  ];
  for (const path of reads) {
    expect([path, (await locked.app.request(setup.owner, "GET", path)).status]).toEqual([path, 200]);
  }
});

test("nothing is deleted when resellers.brands is gone, and revoking the issuer stays allowed", async () => {
  const { setup, kid } = await signedWorld();
  const before = await counts(setup);
  const locked = await lab.lock();
  expect((await locked.app.request(setup.owner, "GET", "/v1/distribution/brands")).status).toBe(200);
  expect(await counts(setup)).toEqual(before);
  const revoked = await locked.app.request(setup.owner, "POST", `/v1/distribution/issuers/${kid}/revoke`);
  expect(revoked.status, revoked.text).toBe(200);
  expect(await counts(setup)).toEqual(before);
});
