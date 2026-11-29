import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { environments } from "@marquekey/db/enterprise/environments";
import { licenses } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { productModes } from "@marquekey/db/products";
import { storeSettings } from "@marquekey/db/store-settings";
import { issuerKeys, roots } from "@marquekey/db/trust";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { createActivationRequest, signInstanceRequest } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { addDays, numericDate } from "@marquekey/platform/time";
import { and, count, eq } from "drizzle-orm";
import { instanceKeyOf, newInstance } from "../../activations/testing/activations.fixtures.ts";
import { addContact } from "../../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FakeStripe, fakeAccountIdOf } from "../../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { runTestDataPurges } from "../../test-data/test-data.service.ts";

const harness = useHarness("environments");
const PUBLIC_URL = "http://localhost";
const STAGING = "e_staging";
const ROOT_PATH = (productId: string, mode: string) => `/v1/products/${productId}/modes/${mode}/root`;

let counter = 0;

function nextSlug(prefix: string) {
  counter += 1;
  return `${prefix}-${counter}`;
}

const contractEnd = () => addDays(harness.clock.now(), 90).toISOString();

interface Created {
  slug: string;
  mode: string;
  productId: string;
  publicKey: string;
  archivedAt: string | null;
}

async function vendor() {
  const owner = harness.principal({ mode: "test" });
  const product = await harness.request(owner, "POST", "/v1/products", {
    slug: nextSlug("env"),
    name: "Environment product",
  });
  expect(product.status).toBe(201);
  const productId = (product.json as { id: string }).id;
  return { owner, productId, staging: { ...owner, mode: STAGING } as TestPrincipal };
}

function create(owner: TestPrincipal, productId: string, slug = "staging", app = harness) {
  return app.request(owner, "POST", "/v1/environments", {
    productId,
    slug,
    name: slug,
    color: "#7c3aed",
  });
}

async function staging() {
  const setup = await vendor();
  const created = await create(setup.owner, setup.productId);
  expect(created.status).toBe(201);
  return { ...setup, environment: created.json as Created };
}

async function planIn(principal: TestPrincipal, productId: string) {
  const plan = await harness.request(principal, "POST", "/v1/plans", {
    productId,
    slug: nextSlug("plan"),
    name: "Pro",
    maxActivations: 5,
  });
  expect(plan.status).toBe(201);
  return (plan.json as { id: string }).id;
}

async function customerIn(principal: TestPrincipal) {
  const customer = await harness.request(principal, "POST", "/v1/customers", {
    name: "Globex",
  });
  expect(customer.status).toBe(201);
  return (customer.json as { id: string }).id;
}

async function licenseIn(principal: TestPrincipal, productId: string) {
  const planId = await planIn(principal, productId);
  const customerId = await customerIn(principal);
  const created = await harness.request(principal, "POST", "/v1/licenses", {
    planId,
    customerId,
    contractEndsAt: contractEnd(),
  });
  expect(created.status, created.text).toBe(201);
  return created.json as { license: { id: string }; licenseKey: string };
}

async function activate(productId: string, licenseKey: string, instance: Awaited<ReturnType<typeof newInstance>>) {
  const { token } = await createActivationRequest({
    key: instanceKeyOf(instance),
    product: productId,
    mode: "test",
    credential: { licenseKey },
    epoch: 0,
    now: numericDate(harness.clock.now()),
  });
  counter += 1;
  return harness.request(
    null,
    "POST",
    "/v1/instance/activate",
    { request: token },
    { ip: `198.18.7.${counter % 250}` },
  );
}

async function refresh(licenseId: string, instance: Awaited<ReturnType<typeof newInstance>>, deps?: typeof harness) {
  const body = {};
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}/v1/instance/refresh`,
    body: JSON.stringify(body),
    license: licenseId,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: numericDate(harness.clock.now()),
  });
  return (deps ?? harness).request(null, "POST", "/v1/instance/refresh", body, { headers });
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return { issuer, app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

test("an environment is a test-type mode of the product with its own root and issuer", async () => {
  const { owner, productId, environment } = await staging();
  expect(environment).toMatchObject({ slug: "staging", mode: STAGING, productId, archivedAt: null });
  expect(environment.publicKey).toStartWith("mk_pub_test_");
  const rows = await harness.db.select().from(roots).where(eq(roots.productId, productId));
  expect(new Set(rows.map((row) => row.mode))).toEqual(new Set(["test", STAGING]));
  expect(new Set(rows.map((row) => row.publicKey)).size).toBe(2);
  const [mode] = await harness.db
    .select()
    .from(productModes)
    .where(and(eq(productModes.productId, productId), eq(productModes.mode, STAGING)));
  expect(mode?.rootId).not.toBeNull();
  expect(mode?.activeIssuerKid).not.toBeNull();
  const keys = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, productId), eq(issuerKeys.mode, STAGING)));
  expect(keys).toHaveLength(1);
  const settings = await harness.db
    .select()
    .from(storeSettings)
    .where(and(eq(storeSettings.productId, productId), eq(storeSettings.mode, STAGING)));
  expect(settings).toHaveLength(1);
  const listed = await harness.request(owner, "GET", `/v1/environments?productId=${productId}`);
  expect((listed.json as { data: Created[] }).data.map((row) => row.slug)).toEqual(["staging"]);
});

test("the slug of a product is unique and each product stops at environments.maxPerProduct", async () => {
  const { owner, productId } = await staging();
  const repeated = await create(owner, productId);
  expect(repeated.status).toBe(409);
  expect(repeated.json).toMatchObject({ code: "environment_exists" });
  expect((await create(owner, productId, "qa")).status).toBe(201);
  expect((await create(owner, productId, "demo")).status).toBe(201);
  const over = await create(owner, productId, "extra");
  expect(over.status).toBe(409);
  expect(over.json).toMatchObject({ code: "environment_limit_reached" });
  const archived = await harness.request({ ...owner, mode: "e_qa" }, "POST", "/v1/environments/qa/archive", {
    productId,
  });
  expect(archived.status).toBe(200);
  expect((await create(owner, productId, "extra")).status).toBe(201);
});

test("the mode header names an environment of the vendor or the request is rejected", async () => {
  const { owner, productId, staging: inStaging } = await staging();
  expect((await harness.request(inStaging, "GET", "/v1/customers")).status).toBe(200);
  const unknown = await harness.request({ ...owner, mode: "e_unknown" }, "GET", "/v1/customers");
  expect(unknown.status).toBe(400);
  const stranger = harness.principal({ mode: STAGING });
  expect((await harness.request(stranger, "GET", "/v1/customers")).status).toBe(400);
  const other = await harness.request(owner, "POST", "/v1/products", { slug: nextSlug("env"), name: "Other" });
  const otherId = (other.json as { id: string }).id;
  const write = await harness.request(inStaging, "POST", "/v1/plans", {
    productId: otherId,
    slug: "no-env",
    name: "Pro",
  });
  expect(write.status).toBe(404);
  expect((await harness.request(inStaging, "GET", `/v1/products/${productId}`)).status).toBe(200);
});

test("data of an environment is invisible from test and live and the other way around", async () => {
  const { owner, staging: inStaging } = await staging();
  const inTest = await customerIn(owner);
  const isolated = await customerIn(inStaging);
  const live = { ...owner, mode: "live" } as TestPrincipal;
  expect((await harness.request(owner, "GET", `/v1/customers/${isolated}`)).status).toBe(404);
  expect((await harness.request(live, "GET", `/v1/customers/${isolated}`)).status).toBe(404);
  expect((await harness.request(inStaging, "GET", `/v1/customers/${inTest}`)).status).toBe(404);
  expect((await harness.request(inStaging, "GET", `/v1/customers/${isolated}`)).status).toBe(200);
});

test("keys carry the test prefix and the server resolves the environment from the row", async () => {
  const { productId, staging: inStaging, owner } = await staging();
  const key = await harness.request(inStaging, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] });
  expect(key.status).toBe(201);
  const created = key.json as { apiKey: { mode: string }; secret: string };
  expect(created.secret).toStartWith("mk_sk_test_");
  expect(created.apiKey.mode).toBe(STAGING);
  const seen = await harness.request(null, "GET", "/v1/customers", undefined, {
    headers: { authorization: `Bearer ${created.secret}` },
  });
  expect(seen.status).toBe(200);
  const mismatch = await harness.request(null, "GET", "/v1/customers", undefined, {
    headers: { authorization: `Bearer ${created.secret}`, "marquekey-mode": "test" },
  });
  expect(mismatch.json).toMatchObject({ code: "mode_mismatch" });
  const { license, licenseKey } = await licenseIn(inStaging, productId);
  expect(licenseKey).toStartWith("mk_lic_test_");
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, license.id));
  expect(row?.mode).toBe(STAGING);
  expect((await harness.request(owner, "GET", `/v1/licenses/${license.id}`)).status).toBe(404);
});

test("a document of an environment says test, verifies with its key and fails with the keys of test and live", async () => {
  const { owner, productId, environment, staging: inStaging } = await staging();
  expect((await harness.request({ ...owner, mode: "live" }, "POST", ROOT_PATH(productId, "live"))).status).toBe(201);
  const liveKey = (
    await harness.db
      .select()
      .from(roots)
      .where(and(eq(roots.productId, productId), eq(roots.mode, "live")))
  )[0]?.publicKey;
  const testKey = (
    await harness.db
      .select()
      .from(roots)
      .where(and(eq(roots.productId, productId), eq(roots.mode, "test")))
  )[0]?.publicKey;
  const { licenseKey } = await licenseIn(inStaging, productId);
  const instance = await newInstance();
  const activated = await activate(productId, licenseKey, instance);
  expect(activated.status).toBe(201);
  const { bundle } = activated.json as { bundle: string };
  const options = {
    product: productId,
    instance: instance.jkt,
    now: numericDate(harness.clock.now()),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  };
  const verified = await verifyBundle(bundle, { ...options, roots: [environment.publicKey] });
  expect(verified.state.result).toBe("valid");
  expect(verified.license.mod).toBe("test");
  await expect(verifyBundle(bundle, { ...options, roots: [liveKey ?? ""] })).rejects.toThrow();
  await expect(verifyBundle(bundle, { ...options, roots: [testKey ?? ""] })).rejects.toThrow();
  const [row] = await harness.db.select().from(activations).where(eq(activations.productId, productId));
  expect(row?.mode).toBe(STAGING);
});

test("an environment only emails users of the vendor, as test mode", async () => {
  const { owner, productId, staging: inStaging } = await staging();
  const [member] = await harness.db
    .select({ email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.vendorId, owner.vendorId));
  const planId = await planIn(inStaging, productId);
  const customerId = await customerIn(inStaging);
  const contact = { vendorId: owner.vendorId, mode: STAGING, customerId };
  await addContact(harness, contact, { email: "outsider@buyer.test" });
  await addContact(harness, contact, { email: member?.email ?? "" });
  await harness.db.delete(emailOutbox);
  const created = await harness.request(inStaging, "POST", "/v1/licenses", {
    planId,
    customerId,
    contractEndsAt: contractEnd(),
    sendKey: true,
  });
  expect(created.status).toBe(201);
  const rows = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, owner.vendorId));
  expect(rows.length).toBeGreaterThan(0);
  const statuses = new Set(rows.map((row) => row.status));
  expect(statuses).toContain("suppressed_test");
  expect(rows.filter((row) => row.status === "pending").length).toBeLessThan(rows.length);
});

test("a Stripe account in test mode serves one test-type mode, live of the same account stays allowed", async () => {
  const stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  const { owner, staging: inStaging } = await staging();
  const first = `rk_test_${"a".repeat(24)}`;
  const second = `rk_test_${"b".repeat(24)}`;
  const third = `rk_test_${"c".repeat(24)}`;
  const live = `rk_live_${"d".repeat(24)}`;
  stripe.accounts.set(second, fakeAccountIdOf(first));
  stripe.accounts.set(live, fakeAccountIdOf(first));
  const connect = (principal: TestPrincipal, secretKey: string) =>
    harness.request(principal, "POST", "/v1/stripe/connections", { secretKey });
  expect((await connect(owner, first)).status).toBe(201);
  const taken = await connect(inStaging, second);
  expect(taken.status).toBe(409);
  expect(taken.json).toMatchObject({ code: "stripe_account_in_use" });
  expect((await connect({ ...owner, mode: "live" }, live)).status).toBe(201);
  const own = await connect(inStaging, third);
  expect(own.status).toBe(201);
  expect(own.json).toMatchObject({ connection: { mode: STAGING, livemode: false } });
});

test("deleting data works by environment and leaves test and the other environments alone", async () => {
  const { owner, productId, staging: inStaging } = await staging();
  expect((await create(owner, productId, "qa")).status).toBe(201);
  const inQa = { ...owner, mode: "e_qa" } as TestPrincipal;
  await licenseIn(inStaging, productId);
  await licenseIn(inQa, productId);
  const test = await licenseIn(owner, productId);
  const [vendorRow] = await harness.db
    .select({ slug: vendors.slug })
    .from(vendors)
    .where(eq(vendors.id, owner.vendorId));
  const purge = await harness.request(inStaging, "DELETE", `/v1/test-data?confirm=${vendorRow?.slug}`);
  expect(purge.status).toBe(202);
  const purgeId = (purge.json as { id: string }).id;
  expect((await harness.request(inStaging, "GET", `/v1/test-data/${purgeId}`)).status).toBe(200);
  expect((await harness.request(owner, "GET", `/v1/test-data/${purgeId}`)).status).toBe(404);
  await runTestDataPurges(harness.deps);
  await runTestDataPurges(harness.deps);
  const left = async (mode: string) => {
    const [row] = await harness.db
      .select({ value: count() })
      .from(licenses)
      .where(and(eq(licenses.vendorId, owner.vendorId), eq(licenses.mode, mode)));
    return row?.value;
  };
  expect(await left(STAGING)).toBe(0);
  expect(await left("e_qa")).toBe(1);
  expect(await left("test")).toBe(1);
  expect((await harness.request(owner, "GET", `/v1/licenses/${test.license.id}`)).status).toBe(200);
  const stillThere = await harness.db.select().from(environments).where(eq(environments.productId, productId));
  expect(stillThere).toHaveLength(2);
  const [customer] = await harness.db
    .select({ value: count() })
    .from(customers)
    .where(and(eq(customers.vendorId, owner.vendorId), eq(customers.mode, STAGING)));
  expect(customer?.value).toBe(0);
});

test("archiving stops new emission and writes in the environment, and its data stays", async () => {
  const { productId, staging: inStaging } = await staging();
  const { license, licenseKey } = await licenseIn(inStaging, productId);
  const first = await newInstance();
  expect((await activate(productId, licenseKey, first)).status).toBe(201);
  const archived = await harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId });
  expect(archived.status).toBe(200);
  expect((archived.json as Created).archivedAt).not.toBeNull();
  const again = await harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId });
  expect((again.json as Created).archivedAt).toBe((archived.json as Created).archivedAt);
  const second = await newInstance();
  const refused = await activate(productId, licenseKey, second);
  expect(refused.status).toBe(503);
  expect(refused.json).toMatchObject({ code: "issuer_unavailable" });
  const write = await harness.request(inStaging, "POST", "/v1/customers", { name: "Late" });
  expect(write.status).toBe(409);
  expect(write.json).toMatchObject({ code: "environment_archived" });
  const renamed = await harness.request(inStaging, "PATCH", "/v1/environments/staging", { productId, name: "Old" });
  expect(renamed.json).toMatchObject({ code: "environment_archived" });
  expect((await harness.request(inStaging, "GET", `/v1/licenses/${license.id}`)).status).toBe(200);
  const refreshed = await refresh(license.id, first);
  expect(refreshed.json).toMatchObject({ code: "issuer_unavailable" });
});

test("an archived environment refuses writes of its product while another product keeps the same slug active", async () => {
  const a = await staging();
  const bProduct = await harness.request(a.owner, "POST", "/v1/products", { slug: nextSlug("env"), name: "Other" });
  const productB = (bProduct.json as { id: string }).id;
  expect((await create(a.owner, productB)).status).toBe(201);
  const inStaging = a.staging;
  const planA = await planIn(inStaging, a.productId);
  const customerId = await customerIn(inStaging);
  expect(
    (await harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId: a.productId })).status,
  ).toBe(200);
  const plan = await harness.request(inStaging, "POST", "/v1/plans", {
    productId: a.productId,
    slug: nextSlug("plan"),
    name: "Pro",
    maxActivations: 5,
  });
  expect([plan.status, (plan.json as { code: string }).code]).toEqual([409, "environment_archived"]);
  const license = await harness.request(inStaging, "POST", "/v1/licenses", {
    planId: planA,
    customerId,
    contractEndsAt: contractEnd(),
  });
  expect([license.status, (license.json as { code: string }).code]).toEqual([409, "environment_archived"]);
  expect((await harness.request(inStaging, "GET", `/v1/plans/${planA}`)).status).toBe(200);
  const inB = await licenseIn(inStaging, productB);
  expect(inB.license.id).toBeTruthy();
  const rows = await harness.db
    .select({ total: count() })
    .from(licenses)
    .where(and(eq(licenses.productId, a.productId), eq(licenses.mode, STAGING)));
  expect(rows[0]?.total).toBe(0);
});

test("an environment is managed from its own mode", async () => {
  const { owner, productId, staging: inStaging } = await staging();
  const fromTest = await harness.request(owner, "PATCH", "/v1/environments/staging", { productId, name: "Pre" });
  expect(fromTest.status).toBe(404);
  const updated = await harness.request(inStaging, "PATCH", "/v1/environments/staging", {
    productId,
    name: "Pre",
    color: "#0f766e",
  });
  expect(updated.json).toMatchObject({ name: "Pre", color: "#0f766e" });
});

test("without the capability the environment is read only, archiving works and instances keep refreshing", async () => {
  const { owner, productId, staging: inStaging } = await staging();
  const { license, licenseKey } = await licenseIn(inStaging, productId);
  const instance = await newInstance();
  expect((await activate(productId, licenseKey, instance)).status).toBe(201);
  const planId = await planIn(inStaging, productId);
  const { issuer, app } = await lockedApp();
  try {
    const created = await create(owner, productId, "qa", app as typeof harness);
    expect(created.status).toBe(403);
    expect(created.json).toMatchObject({ code: "feature_not_licensed", capability: "products.environments" });
    const denied = [
      await app.request(inStaging, "POST", "/v1/plans", { productId, slug: "late", name: "Pro" }),
      await app.request(inStaging, "POST", "/v1/customers", { name: "Late" }),
      await app.request(inStaging, "POST", "/v1/licenses", { planId, customerId: "cus_x" }),
      await app.request(inStaging, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] }),
    ];
    for (const response of denied) {
      expect(response.json).toMatchObject({ code: "feature_not_licensed" });
    }
    expect((await app.request(inStaging, "GET", `/v1/licenses/${license.id}`)).status).toBe(200);
    expect((await app.request(owner, "GET", "/v1/environments")).status).toBe(200);
    expect((await refresh(license.id, instance, app as typeof harness)).status).toBe(200);
    const archived = await app.request(inStaging, "POST", "/v1/environments/staging/archive", { productId });
    expect(archived.status).toBe(200);
    const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, license.id));
    expect(row?.status).toBe("active");
  } finally {
    await issuer.close();
  }
});

test("the licensed limit stops the next environment, two creations in the last place leave one and a lower limit breaks nothing", async () => {
  const { issuer, app } = await lockedApp();
  const operator: TestPrincipal = { ...harness.principal({ mode: "test" }), isOperator: true };
  const install = async (limit: number) => {
    const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: "mk_lic_live_correct-horse-battery-staple",
    });
    const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
      features: ["products.environments"],
      limits: { environments: limit },
    });
    expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  };
  await install(2);
  const { owner, productId } = await vendor();
  const other = await harness.request(owner, "POST", "/v1/products", { slug: nextSlug("env"), name: "Other" });
  const otherId = (other.json as { id: string }).id;
  expect((await create(owner, productId, "one", app as typeof harness)).status).toBe(201);
  const results = await Promise.all([
    create(owner, productId, "two", app as typeof harness),
    create(owner, otherId, "three", app as typeof harness),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expect(results.find((result) => result.status === 409)?.json).toMatchObject({ code: "marquekey_limit_reached" });
  expect(await harness.db.select().from(environments).where(eq(environments.vendorId, owner.vendorId))).toHaveLength(2);
  harness.clock.advance(60_000);
  await install(1);
  const listed = await app.request(owner, "GET", "/v1/environments");
  expect((listed.json as { data: Created[] }).data.every((row) => row.archivedAt === null)).toBe(true);
  expect((listed.json as { data: Created[] }).data).toHaveLength(2);
  const blocked = await create(owner, productId, "four", app as typeof harness);
  expect(blocked.json).toMatchObject({ code: "marquekey_limit_reached" });
});
