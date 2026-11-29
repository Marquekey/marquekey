import { beforeAll, expect, test } from "bun:test";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { LICENSE_TYP } from "@marquekey/format/schemas";
import { parseBundle, parseCompactJws, signInstanceRequest } from "@marquekey/format/sign";
import { addDays } from "@marquekey/platform/time";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { and, eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type Harness, type TestPrincipal, type TestResponse, useHarness } from "../infra/testing.ts";
import { hostServes } from "../product-hosts/product-hosts.service.ts";
import { runDueSyncs, sweepSubscriptions } from "../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";
import { runExportTick } from "./cloud-data.export.ts";
import { pendingActivations } from "./cloud-data.move.ts";
import { useDataBucket } from "./testing/cloud-data.bucket.ts";

const SELF_HOSTED_URL = "https://licenses.vendor.test";
const SELF_HOSTED_HOST = "licenses.vendor.test";

const cloud = useHarness("cloud_data_move_cloud");
const selfHosted = useHarness("cloud_data_move_self", undefined, { publicUrl: SELF_HOSTED_URL });
useDataBucket(cloud);
const fixtures = activationFixtures(cloud);
const random = seededRandom("cloud-data-move");
let addresses = 0;

beforeAll(async () => {
  await cloud.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: cloud.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
});

function activate(harness: Harness, setup: Licensed, instance: Instance) {
  addresses += 1;
  return fixtures
    .activationRequest(setup, instance)
    .then(({ token }) =>
      harness.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: `198.51.100.${addresses}` }),
    );
}

async function signed(
  harness: Harness,
  base: string,
  setup: Licensed,
  instance: Instance,
  path: string,
  body: unknown,
): Promise<TestResponse> {
  const url = `${base}${path}`;
  const headers = await signInstanceRequest({
    method: "POST",
    url,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: Math.floor(harness.clock.now().getTime() / 1000),
  });
  harness.clock.advance(60_000);
  return harness.request(null, "POST", url, body, { headers, ip: "198.51.100.200" });
}

function srcOf(bundle: string): string {
  const { leaf } = parseBundle(bundle, LICENSE_TYP);
  return String((parseCompactJws(leaf, LICENSE_TYP).payload as { src: string }).src);
}

async function exportBytes(owner: TestPrincipal, exportId: string) {
  await runExportTick(cloud.deps);
  const response = await cloud.app.request(`http://localhost/v1/cloud/exports/${exportId}/download`, {
    headers: await cloud.credentialHeaders(owner),
  });
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

async function importInto(destination: TestPrincipal, bytes: Uint8Array, identity: string) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "export.tar.zst.age"));
  form.set("source", "marquekey");
  form.set("identity", identity);
  const uploaded = await selfHosted.app.request(`${SELF_HOSTED_URL}/v1/cloud/imports`, {
    method: "POST",
    headers: await selfHosted.credentialHeaders(destination),
    body: form,
  });
  expect(uploaded.status).toBe(201);
  const { id } = (await uploaded.json()) as { id: string };
  const applied = await selfHosted.request(destination, "POST", `/v1/cloud/imports/${id}/apply`, { identity });
  expect([applied.status, applied.text]).toEqual([200, expect.stringContaining('"applied"')]);
}

async function pointSourceAt(owner: TestPrincipal, productId: string, host = SELF_HOSTED_HOST) {
  const declared = await cloud.request(owner, "POST", `/v1/products/${productId}/hosts`, {
    host,
    isExternal: true,
  });
  expect(declared.status).toBe(201);
  expect(declared.json).toMatchObject({ source: "external", verificationRecord: { type: "TXT" } });
  await cloud.db
    .update(productHosts)
    .set({ verifiedAt: cloud.clock.now() })
    .where(and(eq(productHosts.vendorId, owner.vendorId), eq(productHosts.host, host)));
  const changedSrc = await cloud.request(owner, "PATCH", `/v1/products/${productId}`, {
    srcUrl: `https://${host}`,
    keepAlias: true,
  });
  expect([changedSrc.status, changedSrc.text]).toEqual([200, expect.any(String)]);
}

async function movingVendor() {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const instance = await newInstance();
  const activated = await activate(cloud, setup, instance);
  expect(activated.status).toBe(201);
  expect(srcOf((activated.json as { bundle: string }).bundle)).toBe("http://localhost");
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  const moved = await cloud.request(setup.owner, "POST", "/v1/cloud/vendor/move", {
    url: SELF_HOSTED_URL,
    recipient,
  });
  expect(moved.status).toBe(200);
  expect(moved.json).toMatchObject({ status: "moving", url: SELF_HOSTED_URL, finalExport: { status: "pending" } });
  return { setup, instance, identity, exportId: (moved.json as { finalExport: { id: string } }).finalExport.id };
}

test("a vendor moves from cloud to self-hosted and its instances follow the src without activating again", async () => {
  const { setup, instance, identity, exportId } = await movingVendor();
  const { owner, scope } = setup;

  const frozen = await cloud.request(owner, "POST", `/v1/licenses`, {
    productId: scope.productId,
    planId: setup.plan.id,
    customerId: setup.license.customerId,
  });
  expect([frozen.status, (frozen.json as { code: string }).code]).toEqual([409, "vendor_moving"]);
  const refused = await activate(cloud, setup, await newInstance());
  expect([refused.status, (refused.json as { code: string; url?: string }).code]).toEqual([409, "vendor_moved"]);
  expect((refused.json as { url?: string }).url).toBe(SELF_HOSTED_URL);

  const bytes = await exportBytes(owner, exportId);
  const destination = selfHosted.principal();
  await selfHosted.preparePrincipal(destination);
  await importInto(destination, bytes, identity);
  const backup = await cloud.request(owner, "POST", `/v1/products/${scope.productId}/modes/test/root/backup`);
  expect(backup.status).toBe(200);
  const imported = await selfHosted.request(
    destination,
    "POST",
    `/v1/products/${scope.productId}/modes/test/root/import`,
    {
      file: (backup.json as { file: unknown }).file,
    },
  );
  expect(imported.status).toBe(200);
  const rotated = await selfHosted.request(
    destination,
    "POST",
    `/v1/products/${scope.productId}/modes/test/issuers/rotate`,
  );
  expect(rotated.status).toBeLessThan(300);

  const early = await cloud.request(owner, "POST", "/v1/cloud/vendor/move/finish");
  expect([early.status, (early.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  const [stillMoving] = await cloud.db.select().from(vendors).where(eq(vendors.id, scope.vendorId));
  expect([stillMoving?.status, stillMoving?.movedAt]).toEqual(["moving", null]);
  await pointSourceAt(owner, scope.productId);
  expect(await hostServes(cloud.db, SELF_HOSTED_HOST, cloud.clock.now())).toBeNull();

  const beat = await signed(cloud, "http://localhost", setup, instance, "/v1/instance/heartbeat", { usage: {} });
  expect(beat.json).toMatchObject({ serverStatus: "active", changed: true });
  const followed = await signed(cloud, "http://localhost", setup, instance, "/v1/instance/refresh", {});
  expect(followed.status).toBe(200);
  expect(srcOf((followed.json as { bundle: string }).bundle)).toBe(SELF_HOSTED_URL);

  selfHosted.clock.set(cloud.clock.now());
  const arrived = await signed(selfHosted, SELF_HOSTED_URL, setup, instance, "/v1/instance/refresh", {});
  expect(arrived.status).toBe(200);
  expect(srcOf((arrived.json as { bundle: string }).bundle)).toBe(SELF_HOSTED_URL);
  for (const _ of [1, 2]) {
    const quiet = await signed(selfHosted, SELF_HOSTED_URL, setup, instance, "/v1/instance/heartbeat", { usage: {} });
    expect(quiet.json).toMatchObject({ serverStatus: "active", changed: false });
  }

  const status = await cloud.request(owner, "GET", "/v1/cloud/vendor/move");
  expect(status.json).toMatchObject({ status: "moving", hasChangedSource: true, pendingActivations: 0 });
  const cancel = await cloud.request(owner, "POST", "/v1/cloud/vendor/move/cancel");
  expect([cancel.status, (cancel.json as { code: string }).code]).toEqual([409, "vendor_moved"]);
  const finished = await cloud.request(owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(finished.status).toBe(200);
  expect(finished.json).toMatchObject({ status: "active", movedAt: expect.any(String) });
  const stillRefused = await activate(cloud, setup, await newInstance());
  expect((stillRefused.json as { code: string }).code).toBe("vendor_moved");
  cloud.clock.set(addDays(cloud.clock.now(), 1));
  const alias = await signed(cloud, "http://localhost", setup, instance, "/v1/instance/refresh", {});
  expect(alias.status).toBe(200);
  expect(srcOf((alias.json as { bundle: string }).bundle)).toBe(SELF_HOSTED_URL);
});

test("the instances left on the old address count only live instances of products whose src moved", async () => {
  const { setup } = await movingVendor();
  await pointSourceAt(setup.owner, setup.scope.productId, "licenses-pending.vendor.test");
  expect(await pendingActivations(cloud.db, setup.scope.vendorId, SELF_HOSTED_URL)).toBe(0);
});

test("canceling the move before the src changes brings the vendor back and reopens activations", async () => {
  const { setup } = await movingVendor();
  const canceled = await cloud.request(setup.owner, "POST", "/v1/cloud/vendor/move/cancel");
  expect(canceled.status).toBe(200);
  expect(canceled.json).toMatchObject({ status: "active", url: null });
  const [vendor] = await cloud.db.select().from(vendors).where(eq(vendors.id, setup.scope.vendorId));
  expect(vendor?.movedToUrl).toBeNull();
  expect((await activate(cloud, setup, await newInstance())).status).toBe(201);
  const again = await cloud.request(setup.owner, "POST", "/v1/cloud/vendor/move/cancel");
  expect([again.status, (again.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
});

test("outside cloud the move routes do not exist", async () => {
  const owner = selfHosted.principal();
  const response = await selfHosted.request(owner, "GET", "/v1/cloud/vendor/move");
  expect(response.status).toBe(404);
});

test("after finishing the move a renewal of a customer is processed once, by the self-hosted server", async () => {
  const stripe = new FakeStripe();
  cloud.deps.stripe = stripe;
  selfHosted.deps.stripe = stripe;
  const shop = await openShop(cloud, random);
  const buyer = await newBuyer(cloud, shop, random);
  const order = await placeOrder(cloud, shop, buyer, { storePlanId: shop.preset, interval: "P1M", instances: 1 });
  const world = new StripeWorld(stripe, "mv00x");
  const paid = await world.paySubscription(cloud, order, cloud.clock.now());
  const completed = await deliver(cloud, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(completed.status).toBe(200);
  await runDueSyncs(cloud.deps);
  const licenseId = (await orderRow(cloud, order.id)).licenseId as string;

  const identity = await generateX25519Identity();
  const moved = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move", {
    url: SELF_HOSTED_URL,
    recipient: await identityToRecipient(identity),
  });
  expect(moved.status).toBe(200);
  const bytes = await exportBytes(shop.owner, (moved.json as { finalExport: { id: string } }).finalExport.id);
  const destination = selfHosted.principal();
  await selfHosted.preparePrincipal(destination);
  const connected = await selfHosted.request(destination, "POST", "/v1/stripe/connections", {
    secretKey: `rk_test_Moved${random.bytes(12).toString("hex")}`,
  });
  expect(connected.status).toBe(201);
  const selfConnectionId = (connected.json as { connection: { id: string } }).connection.id;
  await importInto(destination, bytes, identity);
  const [imported] = await selfHosted.db
    .select({ connectionId: subscriptions.stripeConnectionId })
    .from(subscriptions)
    .where(eq(subscriptions.licenseId, licenseId));
  expect(imported?.connectionId).toBe(selfConnectionId);

  await pointSourceAt(shop.owner, shop.productId, "renewals.vendor.test");
  const finished = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(finished.status).toBe(200);
  const [cloudConnection] = await cloud.db
    .select({ status: stripeConnections.status })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, shop.connectionId));
  expect(cloudConnection?.status).toBe("disconnected");

  const renewal = world.renew(paid.subscriptionId, order.amount, "paid");
  const toCloud = await deliver(cloud, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "invoice.paid",
    object: renewal.invoiceId,
  }).catch(() => null);
  expect(toCloud?.status ?? 404).not.toBe(200);
  const toSelfHosted = await deliver(selfHosted, stripe, selfConnectionId, {
    id: world.id("evt"),
    type: "invoice.paid",
    object: renewal.invoiceId,
  });
  expect(toSelfHosted.status).toBe(200);
  await runDueSyncs(cloud.deps);
  await runDueSyncs(selfHosted.deps);
  expect((await eventsOf(cloud, shop.vendorId, "license.renewed")).length).toBe(0);
  expect((await eventsOf(selfHosted, destination.vendorId, "license.renewed")).length).toBe(1);
});

async function paidShop(prefix: string) {
  const stripe = new FakeStripe();
  cloud.deps.stripe = stripe;
  const shop = await openShop(cloud, random);
  const buyer = await newBuyer(cloud, shop, random);
  const order = await placeOrder(cloud, shop, buyer, { storePlanId: shop.preset, interval: "P1M", instances: 1 });
  const world = new StripeWorld(stripe, prefix);
  const paid = await world.paySubscription(cloud, order, cloud.clock.now());
  const completed = await deliver(cloud, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(completed.status).toBe(200);
  await runDueSyncs(cloud.deps);
  const licenseId = (await orderRow(cloud, order.id)).licenseId as string;
  return { stripe, shop, buyer, world, licenseId, subscriptionId: paid.subscriptionId, key: stripe.keysSeen[0] };
}

async function startMove(shop: Shop) {
  const identity = await generateX25519Identity();
  const moved = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move", {
    url: SELF_HOSTED_URL,
    recipient: await identityToRecipient(identity),
  });
  expect(moved.status).toBe(200);
  await pointSourceAt(shop.owner, shop.productId, `finish${random.bytes(4).toString("hex")}.vendor.test`);
}

async function connectionStatus(id: string) {
  const [row] = await cloud.db
    .select({ status: stripeConnections.status })
    .from(stripeConnections)
    .where(eq(stripeConnections.id, id));
  return row?.status;
}

test("finishing the move expires the open renewal checkout and its order before disconnecting Stripe", async () => {
  const { stripe, shop, buyer, world, licenseId, subscriptionId } = await paidShop("mv01x");
  const first = stripe.subscriptions.get(subscriptionId);
  if (first) {
    first.status = "canceled";
  }
  const ended = await deliver(cloud, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "customer.subscription.deleted",
    object: subscriptionId,
  });
  expect(ended.status).toBe(200);
  await runDueSyncs(cloud.deps);
  const renewal = await placeOrder(cloud, shop, buyer, {
    storePlanId: shop.preset,
    interval: "P1M",
    instances: 1,
    targetLicenseId: licenseId,
  });
  await startMove(shop);
  const finished = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(finished.status).toBe(200);
  expect(stripe.expiredSessions.map((row) => row.id)).toEqual([renewal.stripeCheckoutSessionId ?? ""]);
  expect((await orderRow(cloud, renewal.id)).status).toBe("expired");
  expect(await eventsOf(cloud, shop.vendorId, "order.expired")).toHaveLength(1);
  expect(await connectionStatus(shop.connectionId)).toBe("disconnected");
});

test("finishing the move with a paid checkout still waiting for its webhook is stripe_in_use and keeps Stripe", async () => {
  const { stripe, shop, buyer, world } = await paidShop("mv02x");
  const waiting = await placeOrder(cloud, shop, buyer, { storePlanId: shop.preset, interval: "P1M", instances: 1 });
  const paid = await world.paySubscription(cloud, waiting, cloud.clock.now());
  await startMove(shop);
  const refused = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "stripe_in_use", orders: [{ id: waiting.id }] });
  expect(await connectionStatus(shop.connectionId)).toBe("active");
  const [vendor] = await cloud.db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, shop.vendorId));
  expect(vendor?.status).toBe("moving");
  const completed = await deliver(cloud, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(completed.status).toBe(200);
  expect((await orderRow(cloud, waiting.id)).status).toBe("paid");
  const finished = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(finished.status).toBe(200);
  expect(await connectionStatus(shop.connectionId)).toBe("disconnected");
});

test("after finishing the move the daily sweep leaves the subscriptions of the detached connection alone", async () => {
  const { stripe, shop, licenseId, key } = await paidShop("mv03x");
  await startMove(shop);
  await cloud.db
    .update(subscriptions)
    .set({ syncRequestedAt: cloud.clock.now() })
    .where(eq(subscriptions.licenseId, licenseId));
  const finished = await cloud.request(shop.owner, "POST", "/v1/cloud/vendor/move/finish");
  expect(finished.status).toBe(200);
  const [subscription] = await cloud.db.select().from(subscriptions).where(eq(subscriptions.licenseId, licenseId));
  expect(subscription?.status).toBe("active");
  const calls = () => stripe.keysSeen.filter((seen) => seen === key).length;
  const reads = calls();
  for (let day = 0; day < 3; day += 1) {
    cloud.clock.set(addDays(subscription?.currentPeriodEnd ?? cloud.clock.now(), day + 1));
    await sweepSubscriptions(cloud.deps);
  }
  const [after] = await cloud.db.select().from(subscriptions).where(eq(subscriptions.licenseId, licenseId));
  expect(after).toMatchObject({ syncFailingSince: null, syncAttempts: 0 });
  expect(calls()).toBe(reads);
  expect(await eventsOf(cloud, shop.vendorId, "subscription.sync_failed")).toHaveLength(0);
});
