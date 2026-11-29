import { afterEach, expect, test } from "bun:test";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { signInstanceRequest } from "@marquekey/format/sign";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, isNull } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { type Request, useHarness } from "../infra/testing.ts";
import { newBuyer, openTrialShop, startTrial } from "../trials/testing/trials.fixtures.ts";
import { expectLimitReached, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_floating");
const lab = unlicensedLab(harness);
const { licensed, now } = activationFixtures(harness);
const random = seededRandom("unlicensed-floating");
let addresses = 0;

afterEach(lab.reset);

function pool(max: number) {
  return licensed({ plan: { licensingModel: "floating", maxActivations: max } });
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

async function signed(setup: Licensed, instance: Instance, path: string, request: Request, body: unknown = {}) {
  addresses += 1;
  const ip = `198.19.${Math.floor(addresses / 250)}.${(addresses % 250) + 1}`;
  const headers = await signInstanceRequest({
    method: "POST",
    url: `http://localhost${path}`,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: now(),
  });
  return request(null, "POST", path, body, { headers: { ...headers, [CLIENT_IP_HEADER]: ip }, ip });
}

const sellOn = (setup: Licensed, request: Request) =>
  request(setup.owner, "POST", "/v1/licenses", {
    planId: setup.plan.id,
    customerId: setup.license.customerId,
    contractEndsAt: addDays(harness.clock.now(), 30).toISOString(),
  });

async function table(vendorId: string) {
  const one = async (from: typeof licenses | typeof plans | typeof floatingLeases) =>
    (await harness.db.select({ n: count() }).from(from).where(eq(from.vendorId, vendorId)))[0]?.n ?? 0;
  return {
    licenses: await one(licenses),
    plans: await one(plans),
    leases: await one(floatingLeases),
    live: (
      await harness.db
        .select({ n: count() })
        .from(floatingLeases)
        .where(and(eq(floatingLeases.vendorId, vendorId), isNull(floatingLeases.releasedAt)))
    )[0]?.n,
  };
}

test("existing floating licenses keep giving, renewing and releasing leases without licenses.floating", async () => {
  const setup = await pool(2);
  const [first, second] = [await machine(setup), await machine(setup)];
  expect((await signed(setup, first, "/v1/instance/leases/checkout", harness.request)).status).toBe(200);
  const { app } = await lab.lock();
  const before = await table(setup.scope.vendorId);
  const renewed = await signed(setup, first, "/v1/instance/leases/renew", app.request);
  expect(renewed.status, renewed.text).toBe(200);
  const granted = await signed(setup, second, "/v1/instance/leases/checkout", app.request);
  expect(granted.status, granted.text).toBe(200);
  const released = await signed(setup, first, "/v1/instance/leases/release", app.request);
  expect(released.status, released.text).toBe(200);
  const refreshed = await signed(setup, second, "/v1/instance/refresh", app.request);
  expect(refreshed.status, refreshed.text).toBe(200);
  expect(refreshed.json).toMatchObject({ serverStatus: "active" });
  const after = await table(setup.scope.vendorId);
  expect(after.licenses).toBe(before.licenses);
  expect(after.plans).toBe(before.plans);
  expect(after.leases).toBe(before.leases + 1);
});

test("creating floating plans is closed without licenses.floating", async () => {
  const setup = await pool(2);
  const { app } = await lab.lock();
  const before = await table(setup.scope.vendorId);
  const created = await app.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "more-floating",
    name: "Floating",
    licensingModel: "floating",
  });
  expectNotLicensed(created, "licenses.floating");
  expect(await table(setup.scope.vendorId)).toEqual(before);
});

test("creating licenses on a floating plan is closed without licenses.floating", async () => {
  const setup = await pool(2);
  const { app } = await lab.lock();
  const before = await table(setup.scope.vendorId);
  expectNotLicensed(await sellOn(setup, app.request), "licenses.floating");
  expect(await table(setup.scope.vendorId)).toEqual(before);
});

test("changing a plan to floating is closed without licenses.floating", async () => {
  const setup = await licensed();
  const { app } = await lab.lock();
  const before = await table(setup.scope.vendorId);
  expectNotLicensed(
    await app.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, { licensingModel: "floating" }),
    "licenses.floating",
  );
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, setup.plan.id));
  expect(plan?.licensingModel).toBe("node_locked");
  expect(await table(setup.scope.vendorId)).toEqual(before);
});

test("cutting leases stays allowed without licenses.floating", async () => {
  const setup = await pool(1);
  const instance = await machine(setup);
  const taken = await signed(setup, instance, "/v1/instance/leases/checkout", harness.request);
  const leaseId = (taken.json as { leaseId: string }).leaseId;
  const { app } = await lab.lock();
  const listed = await app.request(setup.owner, "GET", `/v1/floating/licenses/${setup.license.id}/leases`);
  expect(listed.status).toBe(200);
  const cut = await app.request(setup.owner, "POST", `/v1/floating/leases/${leaseId}/revoke`);
  expect(cut.status, cut.text).toBe(200);
  expect(cut.json).toMatchObject({ status: "released" });
  const rows = await harness.db.select().from(floatingLeases).where(eq(floatingLeases.id, leaseId));
  expect(rows).toHaveLength(1);
});

test("the floating.licenses limit: up to the limit, one more is 409, two concurrent sales at the last place leave one, leases never block and a lower limit changes nothing", async () => {
  const locked = await lab.lock();
  await lab.install(locked, { features: ["licenses.floating"], limits: { "floating.licenses": 2 } });
  const setup = await pool(2);
  const instance = await machine(setup);
  const sales = await Promise.all([sellOn(setup, locked.app.request), sellOn(setup, locked.app.request)]);
  expect(sales.map((sale) => sale.status).sort()).toEqual([201, 409]);
  expectLimitReached(sales.find((sale) => sale.status === 409) ?? sales[0]);
  expectLimitReached(await sellOn(setup, locked.app.request));
  const before = await table(setup.scope.vendorId);
  expect(before.licenses).toBe(2);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["licenses.floating"], limits: { "floating.licenses": 1 } });
  expect(await table(setup.scope.vendorId)).toEqual(before);
  const leased = await signed(setup, instance, "/v1/instance/leases/checkout", locked.app.request);
  expect(leased.status, leased.text).toBe(200);
  expectLimitReached(await sellOn(setup, locked.app.request));
});

async function trialOnShop() {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const started = await startTrial(harness, shop, buyer, {});
  expect(started.status, started.text).toBe(201);
  const { trialId, licenseId } = started.json as { trialId: string; licenseId: string };
  const floating = await makePlan(shop.ctx, { licensingModel: "floating", maxActivations: 5 });
  const convert = (request: Request) =>
    request(shop.owner, "POST", `/v1/trials/${trialId}/convert`, {
      planId: floating.id,
      contractEndsAt: addDays(harness.clock.now(), 365).toISOString(),
    });
  const planOf = async () => (await harness.db.select().from(licenses).where(eq(licenses.id, licenseId)))[0]?.planId;
  return { shop, buyer, licenseId, floating, convert, planOf };
}

test("converting a trial to a floating plan is closed without licenses.floating", async () => {
  const trial = await trialOnShop();
  const before = await trial.planOf();
  const { app } = await lab.lock();
  expectNotLicensed(await trial.convert(app.request), "licenses.floating");
  expect(await trial.planOf()).toBe(before);
});

test("converting a trial to a floating plan respects the floating.licenses limit", async () => {
  const trial = await trialOnShop();
  const locked = await lab.lock();
  await lab.install(locked, { features: ["licenses.floating"], limits: { "floating.licenses": 1 } });
  const sold = await locked.app.request(trial.shop.owner, "POST", "/v1/licenses", {
    planId: trial.floating.id,
    customerId: trial.buyer.customerIds[0],
    contractEndsAt: addDays(harness.clock.now(), 30).toISOString(),
  });
  expect(sold.status, sold.text).toBe(201);
  const before = await trial.planOf();
  expectLimitReached(await trial.convert(locked.app.request));
  expect(await trial.planOf()).toBe(before);
});
