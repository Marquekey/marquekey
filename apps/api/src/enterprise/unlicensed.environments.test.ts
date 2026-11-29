import { afterEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { customers } from "@marquekey/db/customers";
import { environments } from "@marquekey/db/enterprise/environments";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { createActivationRequest, signInstanceRequest } from "@marquekey/format/sign";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import { eq, sql } from "drizzle-orm";
import { instanceKeyOf, newInstance } from "../activations/testing/activations.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { codeOf, expectLimitReached, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_environments");
const lab = unlicensedLab(harness);
let counter = 0;

afterEach(lab.reset);

function slug(prefix: string) {
  counter += 1;
  return `${prefix}-${counter}`;
}

async function stagingVendor() {
  const owner = harness.principal({ mode: "test" });
  const product = await harness.request(owner, "POST", "/v1/products", { slug: slug("unl"), name: "Unlicensed" });
  expect(product.status).toBe(201);
  const productId = (product.json as { id: string }).id;
  const created = await harness.request(owner, "POST", "/v1/environments", {
    productId,
    slug: "staging",
    name: "Staging",
    color: "#7c3aed",
  });
  expect(created.status).toBe(201);
  return { owner, productId, inStaging: { ...owner, mode: "e_staging" } as TestPrincipal };
}

async function stagingLicense(inStaging: TestPrincipal, productId: string) {
  const plan = await harness.request(inStaging, "POST", "/v1/plans", {
    productId,
    slug: slug("plan"),
    name: "Pro",
    maxActivations: 5,
  });
  const customer = await harness.request(inStaging, "POST", "/v1/customers", { name: "Globex" });
  const license = await harness.request(inStaging, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    contractEndsAt: addDays(harness.clock.now(), 90).toISOString(),
  });
  expect(license.status, license.text).toBe(201);
  return license.json as { license: { id: string }; licenseKey: string };
}

async function rowCounts() {
  const count = async (
    table: typeof plans | typeof customers | typeof licenses | typeof activations | typeof environments,
  ) => (await harness.db.select({ n: sql<number>`count(*)::int` }).from(table))[0]?.n ?? 0;
  return {
    environments: await count(environments),
    plans: await count(plans),
    customers: await count(customers),
    licenses: await count(licenses),
    activations: await count(activations),
  };
}

async function activatedInStaging() {
  const setup = await stagingVendor();
  const issued = await stagingLicense(setup.inStaging, setup.productId);
  const instance = await newInstance();
  const { token } = await createActivationRequest({
    key: instanceKeyOf(instance),
    product: setup.productId,
    mode: "test",
    credential: { licenseKey: issued.licenseKey },
    epoch: 0,
    now: numericDate(harness.clock.now()),
  });
  const activated = await harness.request(null, "POST", "/v1/instance/activate", { request: token });
  expect(activated.status, activated.text).toBe(201);
  const refresh = async (app: typeof harness) => {
    harness.clock.advance(SECONDS.minute * 1000);
    const headers = await signInstanceRequest({
      method: "POST",
      url: "http://localhost/v1/instance/refresh",
      body: "{}",
      license: issued.license.id,
      epoch: 0,
      jwk: instance.key.jwk,
      privateKey: instance.key.signingKey,
      now: numericDate(harness.clock.now()),
    });
    return app.request(null, "POST", "/v1/instance/refresh", {}, { headers });
  };
  return { ...setup, issued, refresh };
}

test("instances activated in an environment keep refreshing without products.environments, also after the document expired and inside the grace", async () => {
  const setup = await activatedInStaging();
  const locked = await lab.lock();
  const before = await rowCounts();
  const refreshed = await setup.refresh(locked.app as typeof harness);
  expect(refreshed.status, refreshed.text).toBe(200);
  expect(refreshed.json).toMatchObject({ serverStatus: "active" });
  harness.clock.advance(40 * SECONDS.day * 1000);
  const late = await setup.refresh(locked.app as typeof harness);
  expect(late.status, late.text).toBe(200);
  expect(late.json).toMatchObject({ serverStatus: "active" });
  expect(await rowCounts()).toEqual(before);
});

test("creating environments is closed without products.environments", async () => {
  const { owner, productId } = await stagingVendor();
  const locked = await lab.lock();
  const before = await rowCounts();
  const response = await locked.app.request(owner, "POST", "/v1/environments", {
    productId,
    slug: "qa",
    name: "QA",
    color: "#0f766e",
  });
  expectNotLicensed(response, "products.environments");
  expect(await rowCounts()).toEqual(before);
});

test("creating licenses, plans and API keys inside an environment is closed without products.environments", async () => {
  const { productId, inStaging } = await stagingVendor();
  const issued = await stagingLicense(inStaging, productId);
  const locked = await lab.lock();
  const before = await rowCounts();
  const [plan] = await harness.db.select().from(plans).where(eq(plans.productId, productId));
  const denied = [
    await locked.app.request(inStaging, "POST", "/v1/licenses", { planId: plan?.id, customerId: "cus_x" }),
    await locked.app.request(inStaging, "POST", "/v1/plans", { productId, slug: "late", name: "Late" }),
    await locked.app.request(inStaging, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] }),
  ];
  for (const response of denied) {
    expectNotLicensed(response);
  }
  expect(issued.license.id).toBeTruthy();
  expect(await rowCounts()).toEqual(before);
});

test("the environment is read only without products.environments and archiving still works", async () => {
  const { owner, productId, inStaging } = await stagingVendor();
  const issued = await stagingLicense(inStaging, productId);
  const locked = await lab.lock();
  const listed = await locked.app.request(owner, "GET", "/v1/environments");
  expect(listed.status).toBe(200);
  expect((listed.json as { data: { slug: string }[] }).data.map((row) => row.slug)).toContain("staging");
  expect((await locked.app.request(inStaging, "GET", `/v1/licenses/${issued.license.id}`)).status).toBe(200);
  const before = await rowCounts();
  const archived = await locked.app.request(inStaging, "POST", "/v1/environments/staging/archive", { productId });
  expect(archived.status, archived.text).toBe(200);
  expect(await rowCounts()).toEqual(before);
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, issued.license.id));
  expect(license?.status).toBe("active");
});

test("nothing of an environment is deleted when the license is gone", async () => {
  const setup = await activatedInStaging();
  const before = await rowCounts();
  const locked = await lab.lock();
  expect((await setup.refresh(locked.app as typeof harness)).status).toBe(200);
  await locked.app.request(setup.owner, "GET", "/v1/environments");
  expect(await rowCounts()).toEqual(before);
});

test("the environments limit: up to the limit, one more is 409, two concurrent at the last place leave one and a lower limit changes nothing", async () => {
  const locked = await lab.lock();
  await lab.install(locked, { features: ["products.environments"], limits: { environments: 2 } });
  const { owner, productId } = await stagingVendor();
  await harness.db.delete(environments);
  const other = await harness.request(owner, "POST", "/v1/products", { slug: slug("unl"), name: "Other" });
  const otherId = (other.json as { id: string }).id;
  const create = (id: string, name: string) =>
    locked.app.request(owner, "POST", "/v1/environments", { productId: id, slug: name, name, color: "#7c3aed" });
  expect((await create(productId, "one")).status).toBe(201);
  const results = await Promise.all([create(productId, "two"), create(otherId, "three")]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expectLimitReached(results.find((result) => result.status === 409) ?? results[0]);
  const before = await rowCounts();
  expect(before.environments).toBe(2);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["products.environments"], limits: { environments: 1 } });
  expect(await rowCounts()).toEqual(before);
  const listed = await locked.app.request(owner, "GET", "/v1/environments");
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  expectLimitReached(await create(productId, "four"));
  expect(codeOf(await create(productId, "five"))).toBe("marquekey_limit_reached");
});
