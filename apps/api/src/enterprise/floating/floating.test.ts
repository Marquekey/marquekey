import { afterEach, beforeEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { licenseDocuments, licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeFloatingLease } from "@marquekey/db/testing/floating.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, type PlanRow } from "@marquekey/db/testing/plans.factory";
import { makeProductLimit } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { vendors } from "@marquekey/db/vendors";
import { LICENSE_TYP } from "@marquekey/format/schemas";
import { createRefreshRequest, parseBundle, parseCompactJws, signInstanceRequest } from "@marquekey/format/sign";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import { and, count, eq } from "drizzle-orm";
import { enterPool } from "../../activations/activations.leases.ts";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  newInstance,
} from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../../infra/client-ip.ts";
import type { Deps } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { runConcurrently, type TestPrincipal, type TestResponse, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { PLAN_GRACE, PLAN_LIFE } from "../../licenses/testing/licenses.fixtures.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "../../stripe-events/testing/stripe-events.fixtures.ts";
import { runTestDataPurges } from "../../test-data/test-data.service.ts";
import { expireFloatingLeases } from "./floating.service.ts";

const harness = useHarness("floating");
const random = seededRandom("floating");
const PUBLIC_URL = "http://localhost";
const LEASE_SECONDS = 3_600;
const { licensed, now, activationRequest, rowsOf, eventsOf } = activationFixtures(harness);

type LockedIssuer = Awaited<ReturnType<typeof startMarquekeyIssuer>>;
const issuers: LockedIssuer[] = [];
let addresses = 0;

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers.length = 0;
  await harness.db.delete(instanceLicense);
});

beforeEach(() => {
  harness.deps.stripe = new FakeStripe();
});

interface Leased {
  leaseId: string;
  bundle: string;
  expiresAt: string;
  serverTime: string;
}

function pool(max: number, plan: Record<string, unknown> = {}) {
  return licensed({ plan: { licensingModel: "floating", maxActivations: max, ...plan } });
}

function claimsOf(bundle: string) {
  return parseCompactJws(parseBundle(bundle, LICENSE_TYP).leaf, LICENSE_TYP).payload as {
    exp: number;
    grace: number;
    iat: number;
  };
}

function nextIp() {
  addresses += 1;
  return `198.18.${Math.floor(addresses / 250)}.${(addresses % 250) + 1}`;
}

async function signed(
  setup: Licensed,
  instance: Instance,
  path: string,
  input: { body?: unknown; epoch?: number } = {},
  app: Pick<typeof harness, "request"> = harness,
): Promise<TestResponse> {
  const body = input.body ?? {};
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}${path}`,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: input.epoch ?? 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: now(),
  });
  return app.request(null, "POST", path, body, { headers: { ...headers, [CLIENT_IP_HEADER]: nextIp() }, ip: nextIp() });
}

const checkout = (setup: Licensed, instance: Instance) => signed(setup, instance, "/v1/instance/leases/checkout");
const renew = (setup: Licensed, instance: Instance) => signed(setup, instance, "/v1/instance/leases/renew");
const release = (setup: Licensed, instance: Instance) => signed(setup, instance, "/v1/instance/leases/release");
const refresh = (setup: Licensed, instance: Instance) => signed(setup, instance, "/v1/instance/refresh");
const heartbeat = (setup: Licensed, instance: Instance) =>
  signed(setup, instance, "/v1/instance/heartbeat", { body: { usage: { seats: 1 } } });
const nextMinute = () => harness.clock.advance(61_000);
const borrow = (setup: Licensed, instance: Instance, seconds?: number) =>
  signed(setup, instance, "/v1/instance/leases/borrow", { body: seconds === undefined ? {} : { seconds } });

async function activate(setup: Licensed, instance: Instance, app: Pick<typeof harness, "request"> = harness) {
  const { token } = await activationRequest(setup, instance);
  return app.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: nextIp() });
}

async function machine(setup: Licensed) {
  const instance = await newInstance();
  await makeActivation(setup.ctx, {
    license: setup.license,
    instanceJkt: instance.jkt,
    instancePublicKey: instance.key.jwk.pub,
    epoch: 0,
  });
  return instance;
}

async function documentsOf(setup: Licensed) {
  return harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.licenseId, setup.license.id));
}

async function leasesOf(setup: Licensed) {
  return harness.db.select().from(floatingLeases).where(eq(floatingLeases.licenseId, setup.license.id));
}

const liveAt = (rows: Awaited<ReturnType<typeof leasesOf>>) =>
  rows.filter((row) => row.releasedAt === null && row.expiresAt > harness.clock.now());

async function setPlan(setup: Licensed, licensingModel: "floating" | "node_locked") {
  await makeProductLimit(setup.ctx, { key: "seats" }).catch(() => null);
  return harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, { licensingModel });
}

async function lockedApp(capabilityLimit?: number) {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const operator: TestPrincipal = { ...harness.principal({ mode: "test" }), isOperator: true };
  const install = async (limit: number) => {
    const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: "mk_lic_live_correct-horse-battery-staple",
    });
    const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
      features: ["licenses.floating"],
      limits: { "floating.licenses": limit },
    });
    expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  };
  if (capabilityLimit !== undefined) {
    await install(capabilityLimit);
  }
  return { app, install, deps };
}

test("50 concurrent checkouts against a pool of 10 give exactly 10 leases", async () => {
  const setup = await pool(10);
  const instances = await Promise.all(Array.from({ length: 50 }, () => machine(setup)));
  const settled = await runConcurrently(50, (index) => checkout(setup, instances[index] as Instance));
  const responses = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  expect(responses).toHaveLength(50);
  expect(responses.filter((response) => response.status === 200)).toHaveLength(10);
  const denied = responses.filter((response) => response.status === 409);
  expect(denied).toHaveLength(40);
  expect(denied.every((response) => (response.json as { code: string }).code === "pool_exhausted")).toBe(true);
  const rows = await leasesOf(setup);
  expect(rows).toHaveLength(10);
  expect(liveAt(rows)).toHaveLength(10);
  expect(new Set(rows.map((row) => row.activationId)).size).toBe(10);
  expect(await eventsOf(setup, "lease.denied")).toHaveLength(40);
}, 180_000);

test("a checkout signs a document that ends with the lease and has no grace, and a pool of 2 refuses the third", async () => {
  const setup = await pool(2);
  const [first, second, third] = [await machine(setup), await machine(setup), await machine(setup)];
  const taken = await checkout(setup, first);
  expect(taken.status).toBe(200);
  const leased = taken.json as Leased;
  const claims = claimsOf(leased.bundle);
  expect(claims.exp - numericDate(harness.clock.now())).toBe(LEASE_SECONDS);
  expect(new Date(leased.expiresAt).getTime()).toBe(claims.exp * 1000);
  expect(claims.grace).toBe(0);
  const [lease] = await leasesOf(setup);
  expect(lease).toMatchObject({ id: leased.leaseId, kind: "lease", releasedAt: null });
  expect((await checkout(setup, second)).status).toBe(200);
  const denied = await checkout(setup, third);
  expect(denied.status).toBe(409);
  expect(denied.json).toMatchObject({ code: "pool_exhausted" });
  expect(denied.json).toHaveProperty("portalUrl");
  expect(denied.json).toHaveProperty("upgradeUrl");
  expect((await eventsOf(setup, "lease.denied"))[0]).toMatchObject({ max: 2, live: 2 });
  nextMinute();
  expect((await checkout(setup, first)).status).toBe(200);
  expect(await leasesOf(setup)).toHaveLength(2);
  expect(await eventsOf(setup, "lease.granted")).toHaveLength(2);
});

test("an expired lease frees its place at once and the job closes it with lease.expired", async () => {
  const setup = await pool(1);
  const [first, second] = [await machine(setup), await machine(setup)];
  expect((await checkout(setup, first)).status).toBe(200);
  expect((await checkout(setup, second)).status).toBe(409);
  harness.clock.advance((LEASE_SECONDS + 1) * 1000);
  expect((await checkout(setup, second)).status).toBe(200);
  expect(await expireFloatingLeases(harness.deps)).toBeGreaterThanOrEqual(1);
  const rows = await leasesOf(setup);
  const closed = rows.find((row) => row.releasedAt !== null);
  expect(closed?.releasedAt).toEqual(closed?.expiresAt as Date);
  expect(liveAt(rows)).toHaveLength(1);
  expect(await eventsOf(setup, "lease.expired")).toHaveLength(1);
  const renewed = await renew(setup, first);
  expect(renewed.status).toBe(404);
  expect(renewed.json).toMatchObject({ code: "lease_not_found" });
});

test("a renewal extends the same lease by the setting and a reduced pool stops renewing the excess", async () => {
  const setup = await pool(2);
  await makeVendorSetting(setup.ctx, { key: "floating.leaseSeconds", value: 600 });
  const [first, second] = [await machine(setup), await machine(setup)];
  const taken = (await checkout(setup, first)).json as Leased;
  expect((await checkout(setup, second)).status).toBe(200);
  expect(new Date(taken.expiresAt).getTime() - harness.clock.now().getTime()).toBe(600_000);
  harness.clock.advance(300_000);
  const renewed = await renew(setup, first);
  expect(renewed.status).toBe(200);
  expect((renewed.json as Leased).leaseId).toBe(taken.leaseId);
  expect(claimsOf((renewed.json as Leased).bundle).exp - numericDate(harness.clock.now())).toBe(600);
  await harness.db.update(licenses).set({ scheduledMaxActivations: 1 }).where(eq(licenses.id, setup.license.id));
  nextMinute();
  const stopped = await renew(setup, first);
  expect(stopped.status).toBe(409);
  expect(stopped.json).toMatchObject({ code: "pool_exhausted" });
  expect(liveAt(await leasesOf(setup))).toHaveLength(2);
  harness.clock.advance(240_000);
  expect((await renew(setup, first)).status).toBe(200);
});

test("a borrow respects its cap, keeps the place until it ends or is returned, and a renewal never shortens it", async () => {
  const setup = await pool(1);
  const [laptop, other] = [await machine(setup), await machine(setup)];
  const tooLong = await borrow(setup, laptop, 604_801);
  expect(tooLong.status).toBe(422);
  expect(tooLong.json).toMatchObject({ code: "borrow_too_long" });
  nextMinute();
  expect((await borrow(setup, laptop)).status).toBe(400);
  nextMinute();
  const borrowed = await borrow(setup, laptop, SECONDS.day);
  expect(borrowed.status).toBe(200);
  const { bundle, expiresAt } = borrowed.json as Leased;
  expect(claimsOf(bundle).exp - numericDate(harness.clock.now())).toBe(SECONDS.day);
  expect(claimsOf(bundle).grace).toBe(0);
  expect((await leasesOf(setup))[0]).toMatchObject({ kind: "borrow" });
  harness.clock.advance(2 * SECONDS.hour * 1000);
  expect((await checkout(setup, other)).status).toBe(409);
  const renewed = await renew(setup, laptop);
  expect(renewed.status).toBe(200);
  expect((renewed.json as Leased).expiresAt).toBe(expiresAt);
  const released = await release(setup, laptop);
  expect(released.status).toBe(200);
  expect(released.json).toMatchObject({ leaseId: (borrowed.json as Leased).leaseId });
  nextMinute();
  expect((await release(setup, laptop)).status).toBe(404);
  nextMinute();
  expect((await checkout(setup, other)).status).toBe(200);
});

test("activate on a floating plan checks out in the same transaction and refuses without room", async () => {
  const setup = await pool(1);
  const [first, second] = [await newInstance(), await newInstance()];
  const activated = await activate(setup, first);
  expect(activated.status).toBe(201);
  const { bundle } = activated.json as { bundle: string; renewAfter: string };
  expect(claimsOf(bundle).grace).toBe(0);
  expect(claimsOf(bundle).exp - numericDate(harness.clock.now())).toBe(LEASE_SECONDS);
  expect(await leasesOf(setup)).toHaveLength(1);
  const denied = await activate(setup, second);
  expect(denied.status).toBe(409);
  expect(denied.json).toMatchObject({ code: "pool_exhausted" });
  expect(await rowsOf(setup)).toHaveLength(1);
  expect(await eventsOf(setup, "lease.denied")).toHaveLength(1);
  harness.clock.advance((LEASE_SECONDS + 1) * 1000);
  expect((await activate(setup, second)).status).toBe(201);
  expect(await rowsOf(setup)).toHaveLength(2);
});

test("machines of a floating plan have no cap of their own and deactivating frees the lease", async () => {
  const setup = await pool(1);
  const [first, second] = [await newInstance(), await newInstance()];
  expect((await activate(setup, first)).status).toBe(201);
  expect((await signed(setup, first, "/v1/instance/deactivate")).status).toBe(200);
  expect(liveAt(await leasesOf(setup))).toHaveLength(0);
  expect(await eventsOf(setup, "lease.released")).toHaveLength(1);
  expect((await activate(setup, second)).status).toBe(201);
  nextMinute();
  const stale = await checkout(setup, first);
  expect(stale.status).toBe(404);
  expect(stale.json).toMatchObject({ code: "activation_not_found" });
});

test("revoking a floating license releases its live leases with lease.released", async () => {
  const setup = await pool(2);
  const instance = await newInstance();
  expect((await activate(setup, instance)).status).toBe(201);
  expect(liveAt(await leasesOf(setup))).toHaveLength(1);
  const revoked = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/revoke`);
  expect(revoked.status, revoked.text).toBe(200);
  expect(liveAt(await leasesOf(setup))).toHaveLength(0);
  expect(await eventsOf(setup, "lease.released")).toEqual([expect.objectContaining({ via: "license_revoked" })]);
});

test("refresh never signs past the live lease and without a lease answers lease_not_found", async () => {
  const setup = await pool(1);
  const instance = await newInstance();
  const activated = (await activate(setup, instance)).json as { bundle: string };
  const leaseEnd = claimsOf(activated.bundle).exp;
  harness.clock.advance(120_000);
  const refreshed = await refresh(setup, instance);
  expect(refreshed.status).toBe(200);
  expect(refreshed.json).toMatchObject({ serverStatus: "active" });
  const { bundle } = refreshed.json as { bundle: string };
  expect(claimsOf(bundle).exp).toBe(leaseEnd);
  const [lease] = await leasesOf(setup);
  expect(lease?.expiresAt.getTime()).toBe(leaseEnd * 1000);
  harness.clock.advance((LEASE_SECONDS + 1) * 1000);
  nextMinute();
  for (const answer of [await refresh(setup, instance), await heartbeat(setup, instance)]) {
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ serverStatus: "active", reason: "lease_not_found", changed: false });
    expect(answer.json).not.toHaveProperty("bundle");
  }
  expect(await leasesOf(setup)).toHaveLength(1);
  expect((await checkout(setup, instance)).status).toBe(200);
});

test("converting a plan to floating sends its next refresh to the pool and the ones without room keep their document", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const [first, second] = [await newInstance(), await newInstance()];
  await activate(setup, first);
  await activate(setup, second);
  await harness.db.update(licenses).set({ scheduledMaxActivations: 1 }).where(eq(licenses.id, setup.license.id));
  expect((await setPlan(setup, "floating")).status).toBe(200);
  const entered = await refresh(setup, first);
  expect(entered.json).toMatchObject({ serverStatus: "active" });
  expect(entered.json).not.toHaveProperty("reason");
  const { bundle } = entered.json as { bundle: string };
  expect(claimsOf(bundle).grace).toBe(0);
  expect(claimsOf(bundle).exp - numericDate(harness.clock.now())).toBe(LEASE_SECONDS);
  nextMinute();
  const left = await refresh(setup, second);
  expect(left.json).toMatchObject({ reason: "lease_not_found", serverStatus: "active" });
  expect(left.json).not.toHaveProperty("bundle");
  expect(await eventsOf(setup, "lease.denied")).toHaveLength(1);
  expect(await rowsOf(setup)).toHaveLength(2);
});

test("the refresh that enters the pool signs one document and answers with it", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const instance = await newInstance();
  await activate(setup, instance);
  expect((await setPlan(setup, "floating")).status).toBe(200);
  const before = await documentsOf(setup);
  const entered = await refresh(setup, instance);
  expect(entered.json).toMatchObject({ serverStatus: "active", changed: true });
  const after = await documentsOf(setup);
  expect(after.length - before.length).toBe(1);
  const [activation] = await rowsOf(setup);
  expect((entered.json as { bundle: string }).bundle).toBe(activation?.bundle ?? "");
});

test("entering the pool with a license revoked or an activation deactivated after the first read signs nothing", async () => {
  const setup = await pool(2);
  const instance = await machine(setup);
  const [stale] = await rowsOf(setup);
  if (!stale) {
    throw new Error("the activation fixture was not inserted");
  }
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, setup.license.id));
  const before = await documentsOf(setup);
  const deps = await withVendor(harness.deps, setup.license.vendorId);
  const entered = await deps.db.transaction((tx) =>
    enterPool(deps, tx, { activation: stale, req: Buffer.alloc(32, 7).toString("base64url") }),
  );
  expect(entered.kind).toBe("stale");
  expect(await leasesOf(setup)).toHaveLength(0);
  expect(await documentsOf(setup)).toHaveLength(before.length);
  await harness.db.update(licenses).set({ status: "active" }).where(eq(licenses.id, setup.license.id));
  await harness.db
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: harness.clock.now() })
    .where(eq(activations.id, stale.id));
  const deactivated = await deps.db.transaction((tx) =>
    enterPool(deps, tx, { activation: stale, req: Buffer.alloc(32, 8).toString("base64url") }),
  );
  expect(deactivated.kind).toBe("stale");
  expect(await leasesOf(setup)).toHaveLength(0);
  expect(instance.jkt).toBe(stale.instanceJkt);
});

test("a refresh entering the pool while the license is revoked answers revoked and takes no lease", async () => {
  const setup = await pool(2);
  const instance = await machine(setup);
  const other = await harness.sql.reserve();
  try {
    await other`begin`;
    await other`select id from licenses where id = ${setup.license.id} for update`;
    const pending = refresh(setup, instance);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await other`update licenses set status = 'revoked' where id = ${setup.license.id}`;
    await other`commit`;
    const response = await pending;
    expect(response.json).toMatchObject({ serverStatus: "revoked", changed: false });
    expect(response.json).not.toHaveProperty("bundle");
  } finally {
    other.release();
  }
  expect(await leasesOf(setup)).toHaveLength(0);
});

test("converting a plan to node_locked closes its leases and the instances count as activations", async () => {
  const setup = await pool(2);
  const [first, second, third] = [await newInstance(), await newInstance(), await newInstance()];
  await activate(setup, first);
  await activate(setup, second);
  expect((await setPlan(setup, "node_locked")).status).toBe(200);
  expect(liveAt(await leasesOf(setup))).toHaveLength(0);
  expect(await eventsOf(setup, "lease.released")).toHaveLength(2);
  const refreshed = await refresh(setup, first);
  expect(refreshed.json).toMatchObject({ serverStatus: "active" });
  const { bundle } = refreshed.json as { bundle: string };
  expect(claimsOf(bundle).grace).toBe(PLAN_GRACE);
  expect(claimsOf(bundle).exp - numericDate(harness.clock.now())).toBe(PLAN_LIFE);
  const refused = await activate(setup, third);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "instance_limit_reached" });
  nextMinute();
  const checkedOut = await checkout(setup, first);
  expect(checkedOut.status).toBe(404);
  expect(checkedOut.json).toMatchObject({ code: "lease_not_found" });
});

test("moving a license to a node_locked plan closes its leases", async () => {
  const setup = await pool(2);
  const instance = await newInstance();
  await activate(setup, instance);
  const other = await harness.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "fixed-seats",
    name: "Fixed",
    maxActivations: 2,
  });
  expect(other.status).toBe(201);
  const moved = await harness.request(setup.owner, "PATCH", `/v1/licenses/${setup.license.id}`, {
    planId: (other.json as { id: string }).id,
  });
  expect(moved.status).toBe(200);
  expect(liveAt(await leasesOf(setup))).toHaveLength(0);
});

test("a reseller plan can not become floating", async () => {
  const setup = await licensed({ plan: { kind: "reseller" } });
  const refused = await setPlan(setup, "floating");
  expect(refused.status).toBe(400);
  expect(refused.json).toMatchObject({ code: "invalid_request" });
});

test("an activation without network on a floating plan needs a borrow within its cap", async () => {
  const setup = await pool(1);
  const instance = await newInstance();
  const { token } = await activationRequest(setup, instance);
  const path = `/v1/licenses/${setup.license.id}/offline-activations`;
  const refused = await harness.request(setup.owner, "POST", path, { request: token });
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "floating_offline_requires_borrow" });
  expect(await rowsOf(setup)).toHaveLength(0);
  const tooLong = await harness.request(setup.owner, "POST", path, { request: token, borrowSeconds: 604_801 });
  expect(tooLong.status).toBe(422);
  expect(tooLong.json).toMatchObject({ code: "borrow_too_long" });
  const borrowed = await harness.request(setup.owner, "POST", path, { request: token, borrowSeconds: SECONDS.day });
  expect(borrowed.status).toBe(201);
  const { bundle, activationId } = borrowed.json as { bundle: string; activationId: string };
  expect(claimsOf(bundle).exp - numericDate(harness.clock.now())).toBe(SECONDS.day);
  expect((await leasesOf(setup))[0]).toMatchObject({ kind: "borrow", activationId });
  harness.clock.advance(120_000);
  const { token: refreshToken } = await createRefreshRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });
  const refreshPath = `/v1/activations/${activationId}/offline-refresh`;
  const plain = await harness.request(setup.owner, "POST", refreshPath, { request: refreshToken });
  expect(plain.status).toBe(422);
  expect(plain.json).toMatchObject({ code: "floating_offline_requires_borrow" });
  harness.clock.advance(SECONDS.day * 1000);
  const bundleAnswer = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/bundle`);
  expect(bundleAnswer.status).toBe(409);
  expect(bundleAnswer.json).toMatchObject({ code: "no_bundle" });
});

test("the vendor sees the leases of a license and cuts one, which frees the place at once", async () => {
  const setup = await pool(1);
  const [first, second] = [await machine(setup), await machine(setup)];
  const taken = (await checkout(setup, first)).json as Leased;
  const listed = await harness.request(setup.owner, "GET", `/v1/floating/licenses/${setup.license.id}/leases`);
  expect(listed.status).toBe(200);
  expect((listed.json as { data: unknown[] }).data).toMatchObject([
    { id: taken.leaseId, kind: "lease", status: "live", instanceJkt: first.jkt },
  ]);
  const cut = await harness.request(setup.owner, "POST", `/v1/floating/leases/${taken.leaseId}/revoke`);
  expect(cut.status).toBe(200);
  expect(cut.json).toMatchObject({ status: "released" });
  expect((await eventsOf(setup, "lease.released"))[0]).toMatchObject({ via: "vendor", leaseId: taken.leaseId });
  expect((await renew(setup, first)).status).toBe(404);
  nextMinute();
  expect((await checkout(setup, second)).status).toBe(200);
  const again = await harness.request(setup.owner, "POST", `/v1/floating/leases/${taken.leaseId}/revoke`);
  expect(again.status).toBe(200);
  expect(await eventsOf(setup, "lease.released")).toHaveLength(1);
  const missing = await harness.request(
    setup.owner,
    "POST",
    "/v1/floating/leases/lea_01JB7Q0000000000000000000/revoke",
  );
  expect(missing.status).toBe(404);
});

test("the vendor reads the leases of a license of a reseller with full access and not with aggregate", async () => {
  const setup = await pool(2);
  const [full, aggregate] = ["rsl_01JB7QRESE11ER00000000F1", "rsl_01JB7QRESE11ER00000000A1"];
  const licenseOf = async (resellerId: string, vendorAccess: "full" | "aggregate") => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `floating:reseller:${resellerId}`,
      tenant: { ...setup.scope, resellerId },
    });
    await makeReseller(ctx, { vendorAccess });
    return makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  };
  const visible = await licenseOf(full, "full");
  const hidden = await licenseOf(aggregate, "aggregate");
  const leasesOf = (id: string) => harness.request(setup.owner, "GET", `/v1/floating/licenses/${id}/leases`);
  expect((await leasesOf(visible.id)).status).toBe(200);
  expect((await leasesOf(hidden.id)).status).toBe(404);
});

test("without licenses.floating creating stops with 403 and everything that sustains instances goes on", async () => {
  const setup = await pool(2);
  const [first, second] = [await machine(setup), await machine(setup)];
  expect((await checkout(setup, first)).status).toBe(200);
  const { app } = await lockedApp();
  const plain = await licensed();
  const created = await app.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "more-floating",
    name: "Floating",
    licensingModel: "floating",
  });
  expect(created.status).toBe(403);
  expect(created.json).toMatchObject({ code: "feature_not_licensed", capability: "licenses.floating" });
  const converted = await app.request(plain.owner, "PATCH", `/v1/plans/${plain.plan.id}`, {
    licensingModel: "floating",
  });
  expect(converted.status).toBe(403);
  const sold = await app.request(setup.owner, "POST", "/v1/licenses", {
    planId: setup.plan.id,
    customerId: setup.license.customerId,
    contractEndsAt: addDays(harness.clock.now(), 30).toISOString(),
  });
  expect(sold.status).toBe(403);
  const renewed = await signed(setup, first, "/v1/instance/leases/renew", {}, app);
  expect(renewed.status).toBe(200);
  expect((await signed(setup, second, "/v1/instance/leases/checkout", {}, app)).status).toBe(200);
  expect((await signed(setup, first, "/v1/instance/leases/borrow", { body: { seconds: 7_200 } }, app)).status).toBe(
    200,
  );
  expect((await signed(setup, first, "/v1/instance/leases/release", {}, app)).status).toBe(200);
  const listed = await app.request(setup.owner, "GET", `/v1/floating/licenses/${setup.license.id}/leases`);
  expect(listed.status).toBe(200);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  const [live] = liveAt(await leasesOf(setup));
  expect(live).toBeDefined();
  const cut = await app.request(setup.owner, "POST", `/v1/floating/leases/${live?.id}/revoke`);
  expect(cut.status).toBe(200);
});

test("floating.licenses stops the next license, two sales in the last place leave one and a lower limit breaks nothing", async () => {
  const { app, install } = await lockedApp(2);
  const setup = await pool(2);
  const instance = await machine(setup);
  const sell = () =>
    app.request(setup.owner, "POST", "/v1/licenses", {
      planId: setup.plan.id,
      customerId: setup.license.customerId,
      contractEndsAt: addDays(harness.clock.now(), 30).toISOString(),
    });
  const sales = await Promise.all([sell(), sell()]);
  expect(sales.map((sale) => sale.status).sort()).toEqual([201, 409]);
  const refused = sales.find((sale) => sale.status === 409);
  expect(refused?.json).toMatchObject({
    code: "marquekey_limit_reached",
    limitKey: "floating.licenses",
    limit: 2,
    used: 2,
  });
  expect((await sell()).status).toBe(409);
  const [counted] = await harness.db
    .select({ value: count() })
    .from(licenses)
    .where(eq(licenses.vendorId, setup.scope.vendorId));
  expect(counted?.value).toBe(2);
  const logged = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "capability.limit_reached")));
  expect(logged.length).toBeGreaterThanOrEqual(2);
  const other = await app.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "still-fixed",
    name: "Fixed",
  });
  const converted = await app.request(setup.owner, "PATCH", `/v1/plans/${(other.json as { id: string }).id}`, {
    licensingModel: "floating",
  });
  expect(converted.status).toBe(409);
  expect(converted.json).toMatchObject({ code: "marquekey_limit_reached" });
  harness.clock.advance(60_000);
  await install(1);
  const leased = await signed(setup, instance, "/v1/instance/leases/checkout", {}, app);
  expect(leased.status).toBe(200);
  const [after] = await harness.db
    .select({ value: count() })
    .from(licenses)
    .where(eq(licenses.vendorId, setup.scope.vendorId));
  expect(after?.value).toBe(2);
});

async function floatingShop() {
  const shop = await openShop(harness, random);
  await harness.db.update(plans).set({ licensingModel: "floating" }).where(eq(plans.id, shop.planId));
  return shop;
}

const monthly = (s: Shop) => ({ storePlanId: s.preset, interval: "P1M", instances: 1 });

function catalogPlan(app: Pick<typeof harness, "request">, s: Shop) {
  return app
    .request(null, "GET", `http://${s.host}/v1/store/${s.slug}/catalog`)
    .then((answer) => (answer.json as { plans: { contactSalesOnly: boolean }[] }).plans[0]);
}

test("without licenses.floating the store opens no checkout of a floating plan and a paid checkout is issued anyway", async () => {
  const shop = await floatingShop();
  const buyer = await newBuyer(harness, shop, random);
  const paid = await placeOrder(harness, shop, buyer, monthly(shop));
  const { app } = await lockedApp();
  expect((await catalogPlan(harness, shop))?.contactSalesOnly).toBe(false);
  expect((await catalogPlan(app, shop))?.contactSalesOnly).toBe(true);
  const closed = await app.request(null, "POST", `http://${shop.host}/v1/store/${shop.slug}/checkout`, monthly(shop), {
    headers: { origin: `http://${shop.host}`, cookie: buyer.cookie },
  });
  expect(closed.status).toBe(409);
  expect(closed.json).toMatchObject({ code: "plan_not_purchasable" });
  const stripe = harness.deps.stripe as FakeStripe;
  const world = new StripeWorld(stripe, "floatx");
  const payment = await world.paySubscription(harness, paid, harness.clock.now());
  const delivered = await deliver(
    { ...harness, request: app.request, clock: harness.clock } as typeof harness,
    stripe,
    shop.connectionId,
    {
      id: world.id("evt"),
      type: "checkout.session.completed",
      object: payment.sessionId,
    },
  );
  expect(delivered.status).toBe(200);
  expect((await orderRow(harness, paid.id)).status).toBe("paid");
  const [issued] = await harness.db.select().from(licenses).where(eq(licenses.planId, shop.planId));
  expect(issued).toBeDefined();
  const rows = await harness.db.select().from(orders).where(eq(orders.vendorId, shop.vendorId));
  expect(rows).toHaveLength(1);
});

test("with floating.licenses full the store closes the plan and a paid checkout goes over the limit", async () => {
  const shop = await floatingShop();
  const buyer = await newBuyer(harness, shop, random);
  const paid = await placeOrder(harness, shop, buyer, monthly(shop));
  const stripe = harness.deps.stripe as FakeStripe;
  const world = new StripeWorld(stripe, "floaty");
  const payment = await world.paySubscription(harness, paid, harness.clock.now());
  await makeLicense(shop.ctx, {
    plan: { id: shop.planId } as PlanRow,
    customer: await makeCustomer(shop.ctx),
  });
  const { app } = await lockedApp(1);
  expect((await catalogPlan(app, shop))?.contactSalesOnly).toBe(true);
  const delivered = await deliver(
    { ...harness, request: app.request, clock: harness.clock } as typeof harness,
    stripe,
    shop.connectionId,
    {
      id: world.id("evt"),
      type: "checkout.session.completed",
      object: payment.sessionId,
    },
  );
  expect(delivered.status).toBe(200);
  expect((await orderRow(harness, paid.id)).status).toBe("paid");
});

test("a floating license lives in an environment mode with the same pool, and purging the mode removes its leases", async () => {
  const setup = await pool(1);
  const owner = setup.owner;
  const created = await harness.request(owner, "POST", "/v1/environments", {
    productId: setup.scope.productId,
    slug: "qa-pool",
    name: "QA",
    color: "#7c3aed",
  });
  expect(created.status).toBe(201);
  const inEnv: TestPrincipal = { ...owner, mode: "e_qa-pool" };
  const plan = await harness.request(inEnv, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "env-pool",
    name: "Pool",
    licensingModel: "floating",
    maxActivations: 1,
    wildcard: true,
  });
  expect(plan.status).toBe(201);
  const customer = await harness.request(inEnv, "POST", "/v1/customers", { name: "QA customer" });
  const sold = await harness.request(inEnv, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    contractEndsAt: addDays(harness.clock.now(), 30).toISOString(),
  });
  expect(sold.status).toBe(201);
  const { license, licenseKey } = sold.json as { license: { id: string }; licenseKey: string };
  const envSetup = { ...setup, license: { ...setup.license, id: license.id }, licenseKey };
  const instance = await newInstance();
  expect((await activate(envSetup, instance)).status).toBe(201);
  const [lease] = await leasesOf(envSetup);
  expect(lease?.mode).toBe("e_qa-pool");
  const denied = await activate(envSetup, await newInstance());
  expect(denied.status).toBe(409);
  const liveView = await harness.request(setup.owner, "GET", `/v1/floating/licenses/${license.id}/leases`);
  expect(liveView.status).toBe(404);
  const seen = await harness.request(inEnv, "GET", `/v1/floating/licenses/${license.id}/leases`);
  expect((seen.json as { data: unknown[] }).data).toHaveLength(1);
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, owner.vendorId));
  const purge = await harness.request(inEnv, "DELETE", `/v1/test-data?confirm=${vendor?.slug}`);
  expect(purge.status).toBe(202);
  await runTestDataPurges(harness.deps);
  await runTestDataPurges(harness.deps);
  expect(await leasesOf(envSetup)).toHaveLength(0);
  expect(await harness.db.select().from(activations).where(eq(activations.licenseId, license.id))).toHaveLength(0);
});

test("a lease of another vendor can not be cut", async () => {
  const setup = await pool(1);
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  const lease = await makeFloatingLease(setup.ctx, { license: setup.license, activation });
  const stranger = harness.principal({ mode: "test" });
  const cut = await harness.request(stranger, "POST", `/v1/floating/leases/${lease.id}/revoke`);
  expect(cut.status).toBe(404);
});
