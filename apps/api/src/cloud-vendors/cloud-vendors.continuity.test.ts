import { beforeEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { licenses } from "@marquekey/db/licenses";
import { instanceSettings } from "@marquekey/db/settings";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { type VendorStatus, vendors } from "@marquekey/db/vendors";
import { signInstanceRequest } from "@marquekey/format/sign";
import { eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { AppError } from "../infra/errors.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type TestResponse, useHarness } from "../infra/testing.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("cloud_vendors_continuity");
const fixtures = activationFixtures(harness);
const random = seededRandom("cloud-vendors-continuity");
const PUBLIC_URL = "http://localhost";
let stripe: FakeStripe;
let worlds = 0;
let addresses = 0;

beforeEach(async () => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
});

async function setCloud() {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
}

type Standing = { status: Exclude<VendorStatus, "suspended"> } | { suspension: "abuse" | "legal" };

const STANDINGS: { label: string; standing: Standing }[] = [
  { label: "read_only", standing: { status: "read_only" } },
  { label: "restricted", standing: { status: "restricted" } },
  { label: "suspended without block_instances", standing: { suspension: "abuse" } },
];

async function putIn(vendorId: string, standing: Standing) {
  await setCloud();
  if ("status" in standing) {
    await harness.db.update(vendors).set({ status: standing.status }).where(eq(vendors.id, vendorId));
    return;
  }
  const isLegal = standing.suspension === "legal";
  await harness.db.update(vendors).set({ status: "suspended" }).where(eq(vendors.id, vendorId));
  await harness.db.insert(vendorSuspensions).values({
    vendorId,
    reason: standing.suspension,
    note: isLegal ? "Court order 42" : null,
    blockInstances: isLegal,
  });
}

function activate(setup: Licensed, instance: Instance) {
  addresses += 1;
  return fixtures
    .activationRequest(setup, instance)
    .then(({ token }) =>
      harness.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: `198.51.100.${addresses}` }),
    );
}

async function signed(setup: Licensed, instance: Instance, path: string, body: unknown): Promise<TestResponse> {
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}${path}`,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: fixtures.now(),
  });
  return harness.request(null, "POST", path, body, { headers });
}

async function activeInstance() {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const instance = await newInstance();
  expect((await activate(setup, instance)).status).toBe(201);
  harness.clock.advance(60_000);
  return { setup, instance };
}

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("it did not fail");
}

for (const { label, standing } of STANDINGS) {
  test(`refresh, heartbeat and activation keep working while the vendor is ${label}`, async () => {
    const { setup, instance } = await activeInstance();
    await putIn(setup.scope.vendorId, standing);
    const refreshed = await signed(setup, instance, "/v1/instance/refresh", {});
    expect(refreshed.status).toBe(200);
    expect(refreshed.json).toMatchObject({ serverStatus: "active", bundle: expect.any(String) });
    expect((refreshed.json as { reason?: string }).reason).toBeUndefined();
    harness.clock.advance(60_000);
    const beat = await signed(setup, instance, "/v1/instance/heartbeat", { usage: {} });
    expect(beat.status).toBe(200);
    expect(beat.json).toMatchObject({ serverStatus: "active" });
    expect((await activate(setup, await newInstance())).status).toBe(201);
  });

  test(`a paid order is fulfilled by the Connect webhook while the vendor is ${label}`, async () => {
    const shop = await openShop(harness, random);
    const buyer = await newBuyer(harness, shop, random);
    const order = await placeOrder(harness, shop, buyer, {
      storePlanId: shop.preset,
      interval: "P1M",
      instances: 1,
    });
    const world = new StripeWorld(stripe, `cv${worlds++}x`);
    const paid = await world.paySubscription(harness, order, harness.clock.now());
    await putIn(shop.vendorId, standing);
    const response = await deliver(harness, stripe, shop.connectionId, {
      id: world.id("evt"),
      type: "checkout.session.completed",
      object: paid.sessionId,
    });
    expect([response.status, response.text]).toEqual([200, JSON.stringify({ received: true })]);
    const after = await orderRow(harness, order.id);
    expect(after.status).toBe("paid");
    const [license] = await harness.db
      .select()
      .from(licenses)
      .where(eq(licenses.id, after.licenseId ?? ""));
    expect(license?.status).toBe("active");
  });
}

test("a legal suspension with block_instances answers vendor_closed without a document and refuses activations", async () => {
  const { setup, instance } = await activeInstance();
  await putIn(setup.scope.vendorId, { suspension: "legal" });
  const refreshed = await signed(setup, instance, "/v1/instance/refresh", {});
  expect(refreshed.status).toBe(200);
  expect(refreshed.json).toMatchObject({ serverStatus: "active", reason: "vendor_closed", changed: false });
  expect((refreshed.json as { bundle?: string }).bundle).toBeUndefined();
  harness.clock.advance(60_000);
  const beat = await signed(setup, instance, "/v1/instance/heartbeat", { usage: {} });
  expect(beat.json).toMatchObject({ serverStatus: "active", reason: "vendor_closed" });
  const refused = await activate(setup, await newInstance());
  expect([refused.status, (refused.json as { code?: string }).code]).toEqual([403, "vendor_suspended"]);
});

test("with block_instances a revoked license still answers revoked and a superseded copy still answers superseded", async () => {
  const revoked = await activeInstance();
  const superseded = await activeInstance();
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, revoked.setup.license.id));
  await harness.db.update(activations).set({ epoch: 1 }).where(eq(activations.licenseId, superseded.setup.license.id));
  await putIn(revoked.setup.scope.vendorId, { suspension: "legal" });
  await harness.db.insert(vendorSuspensions).values({
    vendorId: superseded.setup.scope.vendorId,
    reason: "legal",
    note: "Court order 43",
    blockInstances: true,
  });
  const revokedSince = harness.clock.now();
  const verdicts = [];
  for (const { setup, instance } of [revoked, superseded]) {
    const response = await signed(setup, instance, "/v1/instance/refresh", {});
    const body = response.json as { serverStatus?: string; reason?: string; bundle?: string };
    verdicts.push([response.status, body.serverStatus, body.reason, body.bundle]);
    harness.clock.advance(60_000);
  }
  const [seen] = await harness.db
    .select({ lastSeenAt: activations.lastSeenAt })
    .from(activations)
    .where(eq(activations.licenseId, revoked.setup.license.id));
  expect(seen?.lastSeenAt?.getTime()).toBeLessThan(revokedSince.getTime());
  expect(verdicts).toEqual([
    [200, "revoked", "revoked", undefined],
    [200, "revoked", "superseded", undefined],
  ]);
});

test("a suspended vendor cannot open a checkout in any mode; read_only and restricted do not stop test sales", async () => {
  const { setup } = await activeInstance();
  const scope = { vendorId: setup.scope.vendorId, mode: "test" };
  await putIn(setup.scope.vendorId, { status: "read_only" });
  await assertNewSaleAllowed(harness.deps, scope);
  await putIn(setup.scope.vendorId, { status: "restricted" });
  await assertNewSaleAllowed(harness.deps, scope);
  await putIn(setup.scope.vendorId, { suspension: "abuse" });
  expect((await failure(() => assertNewSaleAllowed(harness.deps, scope))).code).toBe("vendor_suspended");
  expect((await failure(() => assertNewSaleAllowed(harness.deps, { ...scope, mode: "live" }))).code).toBe(
    "vendor_suspended",
  );
});

test("outside cloud a suspension row changes nothing", async () => {
  const { setup, instance } = await activeInstance();
  await putIn(setup.scope.vendorId, { suspension: "legal" });
  await harness.db
    .update(instanceSettings)
    .set({ value: "selfhosted" })
    .where(eq(instanceSettings.key, "instance.profile"));
  const refreshed = await signed(setup, instance, "/v1/instance/refresh", {});
  expect(refreshed.json).toMatchObject({ serverStatus: "active", bundle: expect.any(String) });
  await assertNewSaleAllowed(harness.deps, { vendorId: setup.scope.vendorId, mode: "test" });
});
