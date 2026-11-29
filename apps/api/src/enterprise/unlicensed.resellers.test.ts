import { afterEach, expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { resellerIssuerCertificates, resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { resellers } from "@marquekey/db/resellers";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { revokedIssuers } from "@marquekey/db/trust";
import { addDays } from "@marquekey/platform/time";
import { count, eq } from "drizzle-orm";
import type { Licensed } from "../activations/testing/activations.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { rootSigner } from "../trust/testing/trust.fixtures.ts";
import { checkResellerCertificates } from "./resellers/resellers.renewal.ts";
import {
  codeOf,
  endCustomer,
  expectLimitReached,
  expectNotLicensed,
  unlicensedLab,
  withinSeconds,
} from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_resellers");
const lab = unlicensedLab(harness);
let seeds = 0;

afterEach(lab.reset);

async function vendor() {
  const setup = await withLicense(harness);
  return { ...setup, root: await rootSigner(harness, setup) };
}

type Vendor = Awaited<ReturnType<typeof vendor>>;

async function createReseller(
  setup: Vendor,
  request = harness.request,
  ceiling: Record<string, unknown> = { features: ["*"], limits: {}, mac: 10 },
) {
  seeds += 1;
  return request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `unl-partner-${seeds}`,
    name: `Partner ${seeds}`,
    topology: "tenant",
    contactEmail: `ops${seeds}@partner.example`,
    ceiling,
  });
}

async function partner(setup: Vendor) {
  const created = await createReseller(setup);
  expect(created.status, created.text).toBe(201);
  const id = (created.json as { id: string }).id;
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${id}/issuers`)).status).toBe(200);
  const ctx = createFixtureContext(harness.sql, {
    seed: `unl-resellers:host:${id}`,
    tenant: { ...setup.scope, resellerId: id },
  });
  const { host } = await makeProductHost(ctx, { verifiedAt: harness.clock.now() });
  const as = (extra: Partial<TestPrincipal>): TestPrincipal => ({
    vendorId: setup.scope.vendorId,
    mode: "test",
    resellerId: id,
    ...extra,
  });
  return { id, host, admin: as({ credential: "cookie", resellerRole: "reseller_admin" }) };
}

async function sell(setup: Vendor, seller: TestPrincipal, term: "perpetual" | "fixed" = "perpetual") {
  seeds += 1;
  const plan = await harness.request(seller, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: `unl-plan-${seeds}`,
    name: "Partner plan",
    features: ["reports"],
    limits: {},
    maxActivations: 3,
  });
  const customer = await harness.request(seller, "POST", "/v1/customers", { name: `Customer ${seeds}` });
  const license = await harness.request(seller, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term,
    ...(term === "fixed" ? { contractEndsAt: addDays(harness.clock.now(), 30).toISOString() } : {}),
  });
  expect([plan.status, customer.status, license.status], license.text).toEqual([201, 201, 201]);
  const sold = license.json as { license: { id: string }; licenseKey: string };
  const licensed: Licensed = {
    ...setup,
    license: { ...setup.license, id: sold.license.id },
    licenseKey: sold.licenseKey,
  };
  return { id: sold.license.id, licensed };
}

const tables = async (vendorId: string) => {
  const one = async (
    table: typeof resellers | typeof resellerIssuers | typeof resellerIssuerCertificates | typeof licenses,
  ) => (await harness.db.select({ n: count() }).from(table).where(eq(table.vendorId, vendorId)))[0]?.n ?? 0;
  return {
    resellers: await one(resellers),
    issuers: await one(resellerIssuers),
    certificates: await one(resellerIssuerCertificates),
    licenses: await one(licenses),
  };
};

const issuerRows = (resellerId: string) =>
  harness.db
    .select()
    .from(resellerIssuers)
    .where(eq(resellerIssuers.resellerId, resellerId))
    .orderBy(resellerIssuers.createdAt);

test("instances of reseller customers keep refreshing and sending heartbeats with the issuer of the reseller without resellers.issuers", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  const { licensed } = await sell(setup, seller.admin);
  const customer = endCustomer(harness, licensed, seller.host);
  await customer.activate();
  const locked = await lab.lock();
  const before = await tables(setup.scope.vendorId);
  const refreshed = await customer.refresh(locked.app.request);
  expect(refreshed.serverStatus).toBe("active");
  const beat = await customer.heartbeat(locked.app.request);
  expect(beat.serverStatus).toBe("active");
  expect(await tables(setup.scope.vendorId)).toEqual(before);
});

test("creating resellers and issuers answers 403 without resellers.issuers; a certified kid still checks its certificate", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  const locked = await lab.lock();
  const before = await tables(setup.scope.vendorId);
  expectNotLicensed(await createReseller(setup, locked.app.request), "resellers.issuers");
  expectNotLicensed(await locked.app.request(setup.owner, "POST", `/v1/resellers/${seller.id}/issuers`));
  const [issuer] = await issuerRows(seller.id);
  const renewal = await locked.app.request(
    setup.owner,
    "POST",
    `/v1/resellers/${seller.id}/issuers/${issuer?.kid}/certificate`,
    { certificate: "x.y.z" },
  );
  expect(codeOf(renewal)).toBe("invalid_certificate");
  expect(await tables(setup.scope.vendorId)).toEqual(before);
});

test("new licenses of a reseller from the dashboard or the API answer 403 without resellers.issuers", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  await sell(setup, seller.admin);
  const [plan] = await harness.db.select().from(plans).where(eq(plans.resellerId, seller.id));
  const [customer] = await harness.db.select().from(customers).where(eq(customers.resellerId, seller.id));
  const locked = await lab.lock();
  const before = await tables(setup.scope.vendorId);
  const license = await locked.app.request(seller.admin, "POST", "/v1/licenses", {
    planId: plan?.id,
    customerId: customer?.id,
    term: "perpetual",
  });
  expect([license.status, codeOf(license)]).toEqual([403, "feature_not_licensed"]);
  expect(await tables(setup.scope.vendorId)).toEqual(before);
});

test("resuming a reseller and adding members answer 403 without resellers.issuers", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${seller.id}/suspend`)).status).toBe(200);
  const locked = await lab.lock();
  expectNotLicensed(await locked.app.request(setup.owner, "POST", `/v1/resellers/${seller.id}/resume`));
  expectNotLicensed(
    await locked.app.request(setup.owner, "POST", `/v1/resellers/${seller.id}/members`, {
      email: "new@partner.example",
      role: "reseller_sales",
    }),
  );
  const [row] = await harness.db.select().from(resellers).where(eq(resellers.id, seller.id));
  expect(row?.status).toBe("suspended");
});

test("listing, viewing, suspending, ending, viewing members and revoking issuers stay open without resellers.issuers", async () => {
  const setup = await vendor();
  const first = await partner(setup);
  const second = await partner(setup);
  const locked = await lab.lock();
  const before = await tables(setup.scope.vendorId);
  const listed = await locked.app.request(setup.owner, "GET", "/v1/resellers");
  expect(listed.status).toBe(200);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  expect((await locked.app.request(setup.owner, "GET", `/v1/resellers/${first.id}`)).status).toBe(200);
  expect((await locked.app.request(first.admin, "GET", `/v1/resellers/${first.id}`)).status).toBe(200);
  expect((await locked.app.request(setup.owner, "GET", `/v1/resellers/${first.id}/members`)).status).toBe(200);
  const suspended = await locked.app.request(setup.owner, "POST", `/v1/resellers/${first.id}/suspend`);
  expect([suspended.status, suspended.json]).toEqual([200, expect.objectContaining({ status: "suspended" })]);
  const ended = await locked.app.request(setup.owner, "POST", `/v1/resellers/${second.id}/end`);
  expect([ended.status, ended.json]).toEqual([200, expect.objectContaining({ status: "ended" })]);
  expect(await tables(setup.scope.vendorId)).toEqual(before);
});

test("the certificate of the issuer of a reseller renews on its own without resellers.issuers", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  const sold = await sell(setup, seller.admin);
  const customer = endCustomer(harness, sold.licensed, seller.host);
  await customer.activate();
  const [before] = await issuerRows(seller.id);
  const locked = await lab.lock();
  harness.clock.set(addDays(before?.exp ?? harness.clock.now(), -10));
  await checkResellerCertificates(locked.deps);
  const [after] = await issuerRows(seller.id);
  expect(after?.kid).toBe(before?.kid);
  expect((after?.exp ?? new Date(0)) > (before?.exp ?? new Date(0))).toBe(true);
  harness.clock.set(addDays(before?.exp ?? harness.clock.now(), 1));
  await customer.refresh(locked.app.request);
});

test("revoking an issuer is always allowed without resellers.issuers and certifies a new one", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  const [old] = await issuerRows(seller.id);
  const locked = await lab.lock();
  const revoked = await locked.app.request(
    setup.owner,
    "POST",
    `/v1/resellers/${seller.id}/issuers/${old?.kid}/revoke`,
  );
  expect(revoked.status, revoked.text).toBe(200);
  const listed = await harness.db
    .select()
    .from(revokedIssuers)
    .where(eq(revokedIssuers.kid, old?.kid ?? ""));
  expect(listed).toHaveLength(1);
  expect((await issuerRows(seller.id)).map((row) => row.status).sort()).toEqual(["active", "revoked"]);
});

test("nothing is deleted when resellers.issuers is gone", async () => {
  const setup = await vendor();
  const seller = await partner(setup);
  await sell(setup, seller.admin);
  const before = await tables(setup.scope.vendorId);
  const locked = await lab.lock();
  await locked.app.request(setup.owner, "GET", "/v1/resellers");
  await locked.app.request(setup.owner, "POST", `/v1/resellers/${seller.id}/suspend`);
  expect(await tables(setup.scope.vendorId)).toEqual(before);
});

test("the resellers limit: up to the limit, one more is 409, two concurrent at the last place leave one and a lower limit deletes nothing", async () => {
  const locked = await lab.lock();
  await lab.install(locked, { features: ["resellers.issuers"], limits: { resellers: 2 } });
  const setup = await vendor();
  expect((await createReseller(setup, locked.app.request)).status).toBe(201);
  const results = await Promise.all([
    createReseller(setup, locked.app.request),
    createReseller(setup, locked.app.request),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expectLimitReached(results.find((result) => result.status === 409) ?? results[0]);
  expectLimitReached(await createReseller(setup, locked.app.request));
  const before = await tables(setup.scope.vendorId);
  expect(before.resellers).toBe(2);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["resellers.issuers"], limits: { resellers: 1 } });
  expect(await tables(setup.scope.vendorId)).toEqual(before);
  expectLimitReached(await createReseller(setup, locked.app.request));
});

test("concurrent reseller creations on a small pool never stall it nor answer 500", async () => {
  await lab.onSmallPool(2, async (locked) => {
    await lab.install(locked, { features: ["resellers.issuers"], limits: { resellers: 2 } });
    const setup = await vendor();
    const results = await withinSeconds(
      10,
      Promise.all([1, 2, 3, 4].map(() => createReseller(setup, locked.app.request))),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 201, 409, 409]);
    expect((await tables(setup.scope.vendorId)).resellers).toBe(2);
  });
});

test("concurrent reseller plans of one product on a small pool never stall it nor answer 500", async () => {
  await lab.onSmallPool(2, async (locked) => {
    await lab.install(locked, { features: ["resellers.issuers"] });
    const setup = await vendor();
    const results = await withinSeconds(
      10,
      Promise.all(
        [1, 2, 3, 4].map((n) =>
          locked.app.request(setup.owner, "POST", "/v1/plans", {
            productId: setup.scope.productId,
            slug: `unl-partner-plan-${n}`,
            name: `Partner plan ${n}`,
            kind: "reseller",
            metadata: { reseller: { topology: "tenant" } },
          }),
        ),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([201, 201, 201, 201]);
  });
});
