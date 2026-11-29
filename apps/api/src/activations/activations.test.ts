import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { licenseKeys, licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { products } from "@marquekey/db/products";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { usageReports } from "@marquekey/db/usage";
import {
  instanceRequestFingerprint,
  parseBundle,
  requestFingerprint,
  signInstanceRequest,
} from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { SECONDS } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { addContact, mailsOf } from "../emails/testing/emails.fixtures.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { runConcurrently, type TestResponse, useHarness } from "../infra/testing.ts";
import { markRestored } from "../instance-backups/instance-backups.restore.ts";
import { purgeActivationIps, purgeInstanceChallenges } from "./activations.service.ts";
import {
  type ActivationRequestInput,
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
  OPERATOR,
} from "./testing/activations.fixtures.ts";

const harness = useHarness("activations");
const fixtures = activationFixtures(harness);
const { licensed, now, rowsOf, eventsOf } = fixtures;
const PUBLIC_URL = "http://localhost";
const MINUTE_MS = SECONDS.minute * 1000;
async function settled<T>(runs: Promise<PromiseSettledResult<T>[]>): Promise<T[]> {
  return (await runs).map((run) => {
    if (run.status === "rejected") {
      throw run.reason;
    }
    return run.value;
  });
}

async function activationRequest(setup: Licensed, instance: Instance, input: ActivationRequestInput = {}) {
  return (await fixtures.activationRequest(setup, instance, input)).token;
}

let addresses = 0;

function activateWith(token: string, options: { ip?: string; url?: string } = {}) {
  addresses += 1;
  const ip = options.ip ?? `198.18.${Math.floor(addresses / 250) % 250}.${(addresses % 250) + 1}`;
  return harness.request(null, "POST", options.url ?? "/v1/instance/activate", { request: token }, { ip });
}

async function activate(setup: Licensed, instance: Instance, input: Parameters<typeof activationRequest>[2] = {}) {
  return activateWith(await activationRequest(setup, instance, input));
}

async function signed(
  setup: Licensed,
  instance: Instance,
  input: {
    path: string;
    body?: unknown;
    epoch?: number;
    at?: number;
    nonce?: string;
    license?: string;
    origin?: string;
  },
): Promise<TestResponse> {
  const body = input.body ?? {};
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}${input.path}`,
    body: JSON.stringify(body),
    license: input.license ?? setup.license.id,
    epoch: input.epoch ?? 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: input.at ?? now(),
    ...(input.nonce === undefined ? {} : { nonce: input.nonce }),
  });
  return harness.request(null, "POST", `${input.origin ?? ""}${input.path}`, body, { headers });
}

function refresh(setup: Licensed, instance: Instance, input: { epoch?: number; at?: number; body?: unknown } = {}) {
  return signed(setup, instance, { path: "/v1/instance/refresh", ...input });
}

function nextMinute() {
  harness.clock.advance(MINUTE_MS);
}

test("an instance activates with its signed request and gets a bundle bound to its key", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const response = await activate(setup, instance);
  expect(response.status).toBe(201);
  const body = response.json as { activationId: string; bundle: string; renewAfter: string; serverTime: string };
  expect(body.serverTime).toBe(harness.clock.now().toISOString());
  const verified = await verifyBundle(body.bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: now(),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect(verified.state.result).toBe("valid");
  const [row] = await rowsOf(setup);
  expect(row).toMatchObject({
    id: body.activationId,
    instanceJkt: instance.jkt,
    instancePublicKey: instance.key.jwk.pub,
    epoch: 0,
    status: "active",
    hostname: "build-01.internal",
    labels: { region: "eu-west" },
    lastIpTruncated: expect.stringMatching(/^198\.18\.\d+\.0\/24$/),
  });
  expect(response.text).not.toContain(setup.licenseKey);
  const logged = harness.requestLogs.at(-1);
  expect(logged).toMatchObject({
    credentialKind: "instance",
    instanceJkt: instance.jkt,
    productId: setup.scope.productId,
    requestBody: { request: "[redacted]" },
  });
  expect(JSON.stringify(logged)).not.toContain(setup.licenseKey);
});

test("a product that turns off hostname and labels reporting stores neither", async () => {
  const setup = await licensed();
  await harness.db
    .update(products)
    .set({ hostnameReporting: false, labelsReporting: false })
    .where(eq(products.id, setup.scope.productId));
  expect((await activate(setup, await newInstance())).status).toBe(201);
  const [row] = await rowsOf(setup);
  expect(row).toMatchObject({ hostname: null, labels: null });
});

test("activating again with the same epoch is idempotent and signs a new document", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const first = (await activate(setup, instance)).json as { activationId: string; bundle: string };
  harness.clock.advance(1000);
  const again = await activate(setup, instance);
  expect(again.status).toBe(200);
  const body = again.json as { activationId: string; bundle: string };
  expect(body.activationId).toBe(first.activationId);
  expect(body.bundle).not.toBe(first.bundle);
  expect(await rowsOf(setup)).toHaveLength(1);
});

test("another epoch without takeover is an epoch conflict with its event", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  harness.clock.advance(1000);
  const conflict = await activate(setup, instance, { epoch: 1 });
  expect(conflict.status).toBe(409);
  expect((conflict.json as { code: string }).code).toBe("epoch_conflict");
  expect(await eventsOf(setup, "activation.epoch_conflict")).toEqual([
    expect.objectContaining({ epoch: 1, storedEpoch: 0, takeover: false }),
  ]);
});

test("a takeover needs a greater epoch and a later iat, and moves the activation to a new row", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const first = (await activate(setup, instance, { epoch: 2 })).json as { activationId: string };
  const sameEpoch = await activate(setup, instance, { epoch: 2, takeover: true });
  expect((sameEpoch.json as { code: string }).code).toBe("epoch_conflict");
  const sameIat = await activate(setup, instance, { epoch: 3, takeover: true });
  expect((sameIat.json as { code: string }).code).toBe("epoch_conflict");
  harness.clock.advance(1000);
  const taken = await activate(setup, instance, { epoch: 3, takeover: true });
  expect(taken.status).toBe(200);
  const body = taken.json as { activationId: string };
  expect(body.activationId).not.toBe(first.activationId);
  const rows = await rowsOf(setup);
  expect(rows.find((row) => row.id === first.activationId)?.status).toBe("deactivated");
  expect(rows.find((row) => row.id === body.activationId)).toMatchObject({ status: "active", epoch: 3 });
  expect(await eventsOf(setup, "activation.takeover")).toEqual([
    expect.objectContaining({ activationId: body.activationId, previousActivationId: first.activationId, epoch: 3 }),
  ]);
  expect(await eventsOf(setup, "activation.deactivated")).toEqual([
    expect.objectContaining({ via: "takeover", activationId: first.activationId }),
  ]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(eq(notificationEvents.vendorId, setup.scope.vendorId));
  expect(notices.map((notice) => notice.type)).toEqual(["activation.takeover"]);
  harness.clock.advance(1000);
  const old = await refresh(setup, instance, { epoch: 2 });
  expect(old.json).toMatchObject({ serverStatus: "revoked", reason: "superseded", serverEpoch: 3 });
});

test("the fourth takeover in 24 hours is rate limited with retryAfter", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  for (const epoch of [1, 2, 3]) {
    harness.clock.advance(MINUTE_MS);
    expect((await activate(setup, instance, { epoch, takeover: true })).status).toBe(200);
  }
  harness.clock.advance(MINUTE_MS);
  const limited = await activate(setup, instance, { epoch: 4, takeover: true });
  expect(limited.status).toBe(429);
  expect(limited.json).toMatchObject({ code: "takeover_rate_limited", retryAfter: SECONDS.day - 3 * 60 });
});

test("200 concurrent activations against a license of 10 end with exactly 10", async () => {
  const setup = await licensed({ plan: { maxActivations: 10 } });
  const tokens = await Promise.all(
    Array.from({ length: 200 }, async () => activationRequest(setup, await newInstance())),
  );
  const responses = await settled(
    runConcurrently(200, (index) => activateWith(tokens[index] ?? "", { ip: `10.20.0.${index}` })),
  );
  const statuses = responses.map((response) => response.status);
  expect(statuses.filter((status) => status === 201)).toHaveLength(10);
  expect(statuses.filter((status) => status === 409)).toHaveLength(190);
  expect(
    responses.every(
      (response) => response.status === 201 || (response.json as { code: string }).code === "instance_limit_reached",
    ),
  ).toBe(true);
  expect(await rowsOf(setup)).toHaveLength(10);
}, 120_000);

async function readyWhileLocked(licenseIds: readonly string[], tokens: readonly string[]) {
  const other = await harness.sql.reserve();
  try {
    await other`begin`;
    await other`select id from licenses where id in ${other(licenseIds)} for update`;
    const pending = tokens.map((token) => activateWith(token));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const waited = new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 3_000));
    const ready = await Promise.race([harness.request(null, "GET", "/readyz"), waited]);
    await other`rollback`;
    const responses = await Promise.all(pending);
    return { ready: ready === "waited" ? ready : ready.status, statuses: responses.map((response) => response.status) };
  } finally {
    other.release();
  }
}

test("activations waiting for the lock of one license hold one connection of the pool", async () => {
  const setup = await licensed({ plan: { maxActivations: 30 } });
  const tokens = await Promise.all(
    Array.from({ length: 30 }, async () => activationRequest(setup, await newInstance())),
  );
  const result = await readyWhileLocked([setup.license.id], tokens);
  expect(result.ready).toBe(200);
  expect(result.statuses.filter((status) => status === 201)).toHaveLength(30);
}, 120_000);

test("activations waiting for the locks of many licenses leave free connections in the pool", async () => {
  const setups = await Promise.all(Array.from({ length: 24 }, () => licensed()));
  const tokens = await Promise.all(setups.map(async (setup) => activationRequest(setup, await newInstance())));
  const result = await readyWhileLocked(
    setups.map((setup) => setup.license.id),
    tokens,
  );
  expect(result.ready).toBe(200);
  expect(result.statuses.filter((status) => status === 201)).toHaveLength(24);
}, 120_000);

test("a repeated, expired or foreign activation request is rejected", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const token = await activationRequest(setup, instance);
  expect((await activateWith(token)).status).toBe(201);
  const replayed = await activateWith(token);
  expect(replayed.json).toMatchObject({ code: "replayed_request" });
  const old = await activate(setup, await newInstance(), { iat: now() - 11 * SECONDS.minute });
  expect(old.status).toBe(401);
  expect(old.json).toMatchObject({ code: "clock_skew", serverTime: harness.clock.now().toISOString() });
  const otherProduct = await activate(setup, await newInstance(), { product: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" });
  expect(otherProduct.json).toMatchObject({ code: "unknown_product" });
  const live = await activate(setup, await newInstance(), { mode: "live" });
  expect(live.json).toMatchObject({ code: "mode_mismatch" });
  const forged = await activateWith(`${token.slice(0, -4)}AAAA`);
  expect(forged.status).toBe(401);
  expect(forged.json).toMatchObject({ code: "invalid_signature" });
});

test("a key that is not current, a suspended license and an archived product are rejected", async () => {
  const setup = await licensed();
  const other = await licensed();
  const wrongKey = await activate({ ...setup, licenseKey: `${other.licenseKey}x` }, await newInstance());
  expect(wrongKey.status).toBe(401);
  expect(wrongKey.json).toMatchObject({ code: "invalid_license_key" });
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  expect((await activate(setup, await newInstance())).json).toMatchObject({ code: "license_suspended" });
  await harness.db
    .update(products)
    .set({ archivedAt: harness.clock.now() })
    .where(eq(products.id, other.scope.productId));
  expect((await activate(other, await newInstance())).json).toMatchObject({ code: "product_archived" });
});

test("the stored key hash used as lkh never activates: the base keeps the SHA-256 of the lkh", async () => {
  const setup = await licensed();
  const [stored] = await harness.db
    .select({ keyHash: licenseKeys.keyHash })
    .from(licenseKeys)
    .where(eq(licenseKeys.licenseId, setup.license.id));
  const leaked = Buffer.from(stored?.keyHash ?? "", "hex").toString("base64url");
  const response = await activate(setup, await newInstance(), { licenseKeyHash: leaked });
  expect(response.status).toBe(401);
  expect(response.json).toMatchObject({ code: "invalid_license_key" });
  expect((await activate(setup, await newInstance())).status).toBe(201);
});

test("a request through the verified host of a reseller is wrong_host for a license of the vendor", async () => {
  const setup = await licensed();
  const reseller = await makeReseller(setup.ctx);
  const host = await makeProductHost(setup.ctx, {
    resellerId: reseller.id,
    mode: "test",
    verifiedAt: harness.clock.now(),
  });
  const response = await activateWith(await activationRequest(setup, await newInstance()), {
    url: `http://${host.host}/v1/instance/activate`,
  });
  expect(response.status).toBe(403);
  expect(response.json).toMatchObject({ code: "wrong_host" });
  const instance = await newInstance();
  expect((await activate(setup, instance)).status).toBe(201);
  harness.clock.advance(1000);
  const refreshed = await signed(setup, instance, { path: "/v1/instance/refresh", origin: `http://${host.host}` });
  expect(refreshed.json).toMatchObject({ code: "wrong_host" });
});

test("a deactivated activation holds its place until its document expires, unless the plan says otherwise", async () => {
  const holding = await licensed({ plan: { maxActivations: 1 } });
  const first = await newInstance();
  await activate(holding, first);
  expect((await signed(holding, first, { path: "/v1/instance/deactivate" })).status).toBe(200);
  expect((await activate(holding, await newInstance())).json).toMatchObject({ code: "instance_limit_reached" });
  harness.clock.advance(1000);
  expect((await activate(holding, first)).status).toBe(201);
  expect(await rowsOf(holding)).toHaveLength(2);
  const freeing = await licensed({ plan: { maxActivations: 1, holdsPlaceUntilExpiry: false } });
  const gone = await newInstance();
  await activate(freeing, gone);
  await signed(freeing, gone, { path: "/v1/instance/deactivate" });
  expect((await activate(freeing, await newInstance())).status).toBe(201);
});

test("releasing the place of a deactivated activation lets another instance in", async () => {
  const setup = await licensed({ plan: { maxActivations: 1 } });
  const first = await newInstance();
  const { activationId } = (await activate(setup, first)).json as { activationId: string };
  const active = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/release-slot`);
  expect(active.json).toMatchObject({ code: "activation_not_holding_place" });
  const lost = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/deactivate`);
  expect(lost.json).toMatchObject({ status: "deactivated" });
  expect(await eventsOf(setup, "activation.deactivated")).toEqual([expect.objectContaining({ via: "lost" })]);
  const released = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/release-slot`);
  expect(released.status).toBe(200);
  expect(await eventsOf(setup, "activation.slot_released")).toHaveLength(1);
  expect((await activate(setup, await newInstance())).status).toBe(201);
  harness.clock.advance(1000);
  expect((await refresh(setup, first)).json).toMatchObject({ serverStatus: "ended", reason: "deactivated" });
});

test("the vendor lists the activations of a license, filtered by product and status and paged", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const other = await licensed({ plan: { maxActivations: 3 } });
  const first = await newInstance();
  const { activationId } = (await activate(setup, first)).json as { activationId: string };
  harness.clock.advance(1000);
  await activate(setup, await newInstance());
  await activate(other, await newInstance());
  await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/deactivate`);
  const ofLicense = await harness.request(setup.owner, "GET", `/v1/activations?licenseId=${setup.license.id}&limit=1`);
  const firstPage = ofLicense.json as { data: { id: string; licenseId: string }[]; nextCursor: string | null };
  expect(firstPage.data).toHaveLength(1);
  expect(firstPage.nextCursor).toBeString();
  const nextPage = await harness.request(
    setup.owner,
    "GET",
    `/v1/activations?licenseId=${setup.license.id}&cursor=${firstPage.nextCursor}`,
  );
  const ids = [...firstPage.data, ...(nextPage.json as typeof firstPage).data].map((row) => row.id);
  expect(ids).toHaveLength(2);
  expect(ids).toContain(activationId);
  const deactivated = await harness.request(
    setup.owner,
    "GET",
    `/v1/activations?productId=${setup.scope.productId}&status=deactivated`,
  );
  expect((deactivated.json as typeof firstPage).data.map((row) => row.id)).toEqual([activationId]);
  const foreign = await harness.request(setup.owner, "GET", `/v1/activations?licenseId=${other.license.id}`);
  expect((foreign.json as typeof firstPage).data).toEqual([]);
});

test("a lower max_activations never removes running activations", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  await activate(setup, await newInstance());
  await activate(setup, await newInstance());
  await harness.db.update(licenses).set({ scheduledMaxActivations: 1 }).where(eq(licenses.id, setup.license.id));
  expect((await activate(setup, await newInstance())).json).toMatchObject({ code: "instance_limit_reached" });
  expect((await rowsOf(setup)).filter((row) => row.status === "active")).toHaveLength(2);
});

test("refresh answers 200 with serverStatus and serverTime for each state of the license", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { bundle } = (await activate(setup, instance)).json as { bundle: string };
  harness.clock.advance(1000);
  const beat = await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: {} } });
  expect(beat.json).toMatchObject({ serverStatus: "active", changed: false, serverTime: expect.any(String) });
  const same = await refresh(setup, instance);
  expect(same.status).toBe(200);
  expect(same.json).toMatchObject({ serverStatus: "active", changed: true, serverTime: expect.any(String) });
  expect((same.json as { bundle: string }).bundle).not.toBe(bundle);
  await harness.db.update(licenses).set({ revision: 2 }).where(eq(licenses.id, setup.license.id));
  nextMinute();
  const changed = (await refresh(setup, instance)).json as { changed: boolean; bundle: string };
  expect(changed.changed).toBe(true);
  expect(changed.bundle).not.toBe(bundle);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "dunning" })
    .where(eq(licenses.id, setup.license.id));
  nextMinute();
  const suspended = (await refresh(setup, instance)).json as Record<string, unknown>;
  expect(suspended).toMatchObject({ serverStatus: "suspended", reason: "dunning", changed: false });
  expect(suspended.bundle).toBeUndefined();
  await harness.db
    .update(licenses)
    .set({ status: "active", suspensionReason: null, term: "fixed", contractEndsAt: harness.clock.now() })
    .where(eq(licenses.id, setup.license.id));
  nextMinute();
  expect((await refresh(setup, instance)).json).toMatchObject({ serverStatus: "ended", reason: "contract_ended" });
  await harness.db
    .update(licenses)
    .set({ status: "revoked", term: "perpetual", contractEndsAt: null })
    .where(eq(licenses.id, setup.license.id));
  nextMinute();
  expect((await refresh(setup, instance)).json).toMatchObject({ serverStatus: "revoked", reason: "revoked" });
});

test("a refresh with a greater epoch is an epoch conflict that the vendor can accept from the dashboard", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = (await activate(setup, instance)).json as { activationId: string };
  harness.clock.advance(1000);
  const restored = await refresh(setup, instance, { epoch: 1 });
  expect(restored.json).toMatchObject({ serverStatus: "active", reason: "epoch_conflict", changed: false });
  expect((restored.json as Record<string, unknown>).bundle).toBeUndefined();
  const wrong = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/accept-epoch`, {
    epoch: 5,
  });
  expect(wrong.json).toMatchObject({ code: "epoch_conflict" });
  const accepted = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/accept-epoch`, {
    epoch: 1,
  });
  expect(accepted.json).toMatchObject({ status: "active", epoch: 1 });
  nextMinute();
  const healed = await refresh(setup, instance, { epoch: 1 });
  expect(healed.json).toMatchObject({ serverStatus: "active", changed: true });
  nextMinute();
  expect((await refresh(setup, instance, { epoch: 0 })).json).toMatchObject({
    serverStatus: "revoked",
    reason: "superseded",
    serverEpoch: 1,
  });
});

test("a new epoch on every refresh does not open a new rate limit budget nor a new conflict event", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  harness.clock.advance(1000);
  const restored = await refresh(setup, instance, { epoch: 1 });
  expect(restored.json).toMatchObject({ reason: "epoch_conflict" });
  for (let epoch = 2; epoch <= 10; epoch += 1) {
    expect((await refresh(setup, instance, { epoch })).status).toBe(429);
  }
  const current = await refresh(setup, instance);
  expect(current.status).toBe(200);
  expect(current.json).toMatchObject({ serverStatus: "active", changed: true });
  nextMinute();
  expect((await refresh(setup, instance, { epoch: 11 })).json).toMatchObject({ reason: "epoch_conflict" });
  expect(await eventsOf(setup, "activation.epoch_conflict")).toEqual([
    expect.objectContaining({ epoch: 1, storedEpoch: 0, takeover: false }),
  ]);
});

test("a signed request of an instance without any activation row is activation_not_found", async () => {
  const setup = await licensed();
  const response = await refresh(setup, await newInstance());
  expect(response.status).toBe(404);
  expect(response.json).toMatchObject({ code: "activation_not_found" });
});

test("a refresh that signs does not wait for another refresh of the same license", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  nextMinute();
  const other = await harness.sql.reserve();
  try {
    await other`begin`;
    await other`select id from licenses where id = ${setup.license.id} for share`;
    const waited = new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 5_000));
    const response = await Promise.race([refresh(setup, instance), waited]);
    expect(response === "waited" ? response : response.status).toBe(200);
    expect(response === "waited" ? null : response.json).toMatchObject({ changed: true });
  } finally {
    await other`rollback`;
    other.release();
  }
});

test("a repeated nonce, a skewed clock and a bad signature are 401 with serverTime", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  const nonce = randomBytes(16).toString("base64url");
  expect((await signed(setup, instance, { path: "/v1/instance/refresh", nonce })).status).toBe(200);
  nextMinute();
  const replayed = await signed(setup, instance, { path: "/v1/instance/refresh", nonce });
  expect(replayed.json).toMatchObject({ code: "replayed_request" });
  const skewed = await refresh(setup, instance, { at: now() - 301 });
  expect(skewed.status).toBe(401);
  expect(skewed.json).toMatchObject({ code: "clock_skew", serverTime: harness.clock.now().toISOString() });
  const stranger = await newInstance();
  const forged = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}/v1/instance/refresh`,
    body: "{}",
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: stranger.key.signingKey,
    now: now(),
  });
  const rejected = await harness.request(null, "POST", "/v1/instance/refresh", {}, { headers: forged });
  expect(rejected.json).toMatchObject({ code: "invalid_signature", serverTime: expect.any(String) });
  const unsigned = await harness.request(null, "POST", "/v1/instance/refresh", {});
  expect(unsigned.status).toBe(401);
  const valid = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}/v1/instance/refresh`,
    body: "{}",
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: now(),
  });
  const signature = valid["Marquekey-Instance-Signature"];
  expect(signature).toHaveLength(4498);
  const short = { ...valid, "Marquekey-Instance-Signature": signature.slice(0, -1) };
  const truncated = await harness.request(null, "POST", "/v1/instance/refresh", {}, { headers: short });
  expect([truncated.status, truncated.json]).toEqual([401, expect.objectContaining({ code: "invalid_signature" })]);
});

test("the signature covers the exact body bytes, with a BOM or invalid UTF-8", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  const send = async (body: Uint8Array<ArrayBuffer>) => {
    const headers = await signInstanceRequest({
      method: "POST",
      url: `${PUBLIC_URL}/v1/instance/heartbeat`,
      body,
      license: setup.license.id,
      epoch: 0,
      jwk: instance.key.jwk,
      privateKey: instance.key.signingKey,
      now: now(),
    });
    const response = await harness.app.request("/v1/instance/heartbeat", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", [CLIENT_IP_HEADER]: "198.18.250.1" },
      body,
    });
    return { status: response.status, json: (await response.json()) as { code?: string } };
  };
  const bom = await send(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("{}")]));
  expect(bom.json.code).not.toBe("invalid_signature");
  const invalid = await send(new Uint8Array([0x7b, 0xff, 0x7d]));
  expect([invalid.status, invalid.json.code]).toEqual([400, "invalid_request"]);
  const tampered = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}/v1/instance/heartbeat`,
    body: new Uint8Array([0x7b, 0xfe, 0x7d]),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: now(),
  });
  const swapped = await harness.app.request("/v1/instance/heartbeat", {
    method: "POST",
    headers: { ...tampered, "content-type": "application/json", [CLIENT_IP_HEADER]: "198.18.250.2" },
    body: new Uint8Array([0x7b, 0xff, 0x7d]),
  });
  expect(((await swapped.json()) as { code?: string }).code).toBe("invalid_signature");
});

test("the challenge returns a fresh nonce and the time of the server", async () => {
  const response = await harness.request(null, "GET", "/v1/instance/challenge");
  expect(response.json).toMatchObject({ serverTime: harness.clock.now().toISOString(), expiresIn: 600 });
  expect((response.json as { nonce: string }).nonce).toMatch(/^[A-Za-z0-9_-]{21}[AQgw]$/);
});

test("heartbeat reports changed without signing and ignores a usage report older than the last one", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = (await activate(setup, instance)).json as { activationId: string };
  harness.clock.advance(1000);
  const beat = await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: { seats: 4 } } });
  expect(beat.status).toBe(200);
  expect(beat.json).toMatchObject({ serverStatus: "active", changed: false });
  expect((beat.json as Record<string, unknown>).bundle).toBeUndefined();
  await harness.db.update(licenses).set({ revision: 3 }).where(eq(licenses.id, setup.license.id));
  nextMinute();
  const stale = await signed(setup, instance, {
    path: "/v1/instance/heartbeat",
    body: { usage: { seats: 9 } },
    at: now() - 120,
  });
  expect(stale.json).toMatchObject({ changed: true });
  const reports = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId));
  expect(reports.map((report) => report.usage)).toEqual([{ seats: 4 }]);
});

test("a check-in signed in the same second as the activation records its usage, and its replay is refused", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = (await activate(setup, instance)).json as { activationId: string };
  const nonce = randomBytes(16).toString("base64url");
  const first = await signed(setup, instance, { path: "/v1/instance/refresh", body: { usage: { seats: 3 } }, nonce });
  expect(first.status).toBe(200);
  const replayed = await signed(setup, instance, {
    path: "/v1/instance/refresh",
    body: { usage: { seats: 3 } },
    nonce,
  });
  expect(replayed.status).toBe(401);
  expect(replayed.json).toMatchObject({ code: "replayed_request" });
  const beat = await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: { seats: 4 } } });
  expect(beat.status).toBe(200);
  const reports = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId));
  expect(reports.map((report) => report.usage)).toEqual([{ seats: 3 }, { seats: 4 }]);
  const [row] = await rowsOf(setup);
  expect(row?.lastSeenAt?.getTime()).toBe(harness.clock.now().getTime());
  expect(row?.lastSignatureAt?.getTime()).toBe(now() * 1000);
});

test("100 concurrent heartbeats are not serialized behind the lock of the license", async () => {
  const setup = await licensed({ plan: { maxActivations: 100 } });
  await harness.db
    .update(licenses)
    .set({ overLimit: [{ limit: "seats", used: 26, max: 25 }], overLimitSince: harness.clock.now() })
    .where(eq(licenses.id, setup.license.id));
  const instances = await Promise.all(Array.from({ length: 100 }, () => newInstance()));
  for (const instance of instances) {
    await makeActivation(setup.ctx, {
      license: setup.license,
      instanceJkt: instance.jkt,
      instancePublicKey: instance.key.jwk.pub,
      epoch: 0,
    });
  }
  const statuses = await harness.db.transaction(async (tx) => {
    await tx.select().from(licenses).where(eq(licenses.id, setup.license.id)).for("update");
    const responses = await settled(
      runConcurrently(100, (index) => {
        const instance = instances[index] ?? instances[0];
        return instance
          ? signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: { seats: index } } })
          : Promise.reject(new Error("no instance"));
      }),
    );
    return responses.map((response) => response.status);
  });
  expect(statuses.every((status) => status === 200)).toBe(true);
}, 60_000);

test("deactivating with another epoch changes nothing; with the current one it ends the activation", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  const other = await signed(setup, instance, { path: "/v1/instance/deactivate", epoch: 7 });
  expect(other.status).toBe(200);
  expect((await rowsOf(setup))[0]?.status).toBe("active");
  const done = await signed(setup, instance, { path: "/v1/instance/deactivate" });
  expect(done.json).toMatchObject({ deactivatedAt: harness.clock.now().toISOString() });
  const again = await signed(setup, instance, { path: "/v1/instance/deactivate" });
  expect(again.json).toEqual(done.json);
  expect(await eventsOf(setup, "activation.deactivated")).toEqual([expect.objectContaining({ via: "instance" })]);
  harness.clock.advance(1000);
  expect((await refresh(setup, instance)).json).toMatchObject({ serverStatus: "ended", reason: "deactivated" });
});

test("the IP is truncated to /24 or /48, not stored with retention 0, and purged after its retention", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  await activateWith(await activationRequest(setup, await newInstance()), { ip: "2001:db8:abcd:12::1" });
  expect((await rowsOf(setup))[0]?.lastIpTruncated).toBe("2001:db8:abcd::/48");
  harness.clock.advance(31 * SECONDS.day * 1000);
  expect(await purgeActivationIps(harness.deps)).toBeGreaterThanOrEqual(1);
  expect((await rowsOf(setup))[0]?.lastIpTruncated).toBeNull();
  await makeVendorSetting(setup.ctx, { key: "activations.ipRetentionDays", value: 0 });
  await activate(setup, await newInstance());
  expect((await rowsOf(setup)).map((row) => row.lastIpTruncated)).toEqual([null, null]);
  expect(await purgeInstanceChallenges(harness.deps)).toBeGreaterThanOrEqual(1);
});

test("while signing is paused activation and a refresh that must sign answer issuer_unavailable; heartbeat answers", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  await markRestored(harness.deps, { backupId: "bkp_paused", createdAt: harness.clock.now().toISOString() });
  const paused = await activate(setup, await newInstance());
  expect(paused.status).toBe(503);
  expect(paused.json).toMatchObject({ code: "issuer_unavailable" });
  await harness.db.update(licenses).set({ revision: 4 }).where(eq(licenses.id, setup.license.id));
  harness.clock.advance(1000);
  const beat = await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: {} } });
  expect(beat.json).toMatchObject({ serverStatus: "active", changed: true });
  const refreshed = await refresh(setup, instance);
  expect(refreshed.status).toBe(503);
  expect(refreshed.json).toMatchObject({ code: "issuer_unavailable" });
  const pending = await harness.request(OPERATOR, "GET", "/v1/restores/pending");
  const restoreId = (pending.json as { restore: { id: string } }).restore.id;
  expect((await harness.request(OPERATOR, "POST", `/v1/restores/${restoreId}/trust-review`)).status).toBe(200);
  nextMinute();
  expect((await refresh(setup, instance)).json).toMatchObject({ serverStatus: "active", changed: true });
});

test("a refresh or heartbeat without report fields keeps hostname, labels and version", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  harness.clock.advance(1000);
  await refresh(setup, instance, { body: { version: "2.1.0" } });
  nextMinute();
  expect((await refresh(setup, instance)).status).toBe(200);
  expect((await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: {} } })).status).toBe(200);
  expect((await rowsOf(setup))[0]).toMatchObject({
    hostname: "build-01.internal",
    labels: { region: "eu-west" },
    version: "2.1.0",
  });
});

test("a restored or superseded copy has its own rate limit and never spends the budget of the running one", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  harness.clock.advance(1000);
  expect((await refresh(setup, instance, { epoch: 1 })).json).toMatchObject({ reason: "epoch_conflict" });
  expect((await refresh(setup, instance, { epoch: 0 })).json).toMatchObject({ serverStatus: "active" });
  harness.clock.advance(1000);
  expect((await activate(setup, instance, { epoch: 1, takeover: true })).status).toBe(200);
  harness.clock.advance(1000);
  expect((await refresh(setup, instance, { epoch: 0 })).json).toMatchObject({ reason: "superseded" });
  expect((await refresh(setup, instance, { epoch: 1 })).json).toMatchObject({ serverStatus: "active" });
});

test("an iat ahead of the server clock is stored as the time of the server, so a later takeover is accepted", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance, { iat: now() + 200 });
  expect((await rowsOf(setup))[0]?.lastSignatureAt?.toISOString()).toBe(harness.clock.now().toISOString());
  harness.clock.advance(1000);
  expect((await activate(setup, instance, { epoch: 1, takeover: true })).status).toBe(200);
});

test("a takeover confirmed from the dashboard keeps the time of the last accepted request", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = (await activate(setup, instance)).json as { activationId: string };
  const before = (await rowsOf(setup))[0]?.lastSignatureAt;
  harness.clock.advance(1000);
  await refresh(setup, instance, { epoch: 1 });
  const accepted = (
    await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/accept-epoch`, { epoch: 1 })
  ).json as { id: string };
  const row = (await rowsOf(setup)).find((candidate) => candidate.id === accepted.id);
  expect(row?.lastSignatureAt?.toISOString()).toBe(before?.toISOString());
});

test("a deactivated activation does not record usage", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = (await activate(setup, instance)).json as { activationId: string };
  await signed(setup, instance, { path: "/v1/instance/deactivate" });
  harness.clock.advance(1000);
  const response = await refresh(setup, instance, { body: { usage: { seats: 2 } } });
  expect(response.json).toMatchObject({ serverStatus: "ended", reason: "deactivated" });
  expect(await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId))).toEqual([]);
});

test("a failed activation is still logged with the instance, the product and the license", async () => {
  const setup = await licensed();
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  const instance = await newInstance();
  expect((await activate(setup, instance)).json).toMatchObject({ code: "license_suspended" });
  expect(harness.requestLogs.at(-1)).toMatchObject({
    instanceJkt: instance.jkt,
    productId: setup.scope.productId,
    licenseId: setup.license.id,
    code: "license_suspended",
  });
});

test("activations that race with a key rotation never succeed with the rotated key", async () => {
  const setup = await licensed({ plan: { maxActivations: 20 } });
  const tokens = await Promise.all(
    Array.from({ length: 8 }, async () => activationRequest(setup, await newInstance())),
  );
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => {};
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const rotation = harness.db.transaction(async (tx) => {
    await tx.select().from(licenses).where(eq(licenses.id, setup.license.id)).for("update");
    await tx.update(licenseKeys).set({ status: "rotated" }).where(eq(licenseKeys.licenseId, setup.license.id));
    await tx.insert(licenseKeys).values({
      id: `lkey_${randomBytes(13).toString("hex").toUpperCase().slice(0, 26)}`,
      vendorId: setup.scope.vendorId,
      productId: setup.scope.productId,
      mode: "test",
      licenseId: setup.license.id,
      keyHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
      keyPrefix: KEY_PREFIXES.licenseKeyTest.prefix,
    });
    locked();
    await gate;
  });
  await isLocked;
  const attempts = settled(runConcurrently(tokens.length, (index) => activateWith(tokens[index] ?? "")));
  await new Promise((resolve) => setTimeout(resolve, 300));
  release();
  await rotation;
  const responses = await attempts;
  expect(responses.map((response) => (response.json as { code?: string }).code)).toEqual(
    tokens.map(() => "invalid_license_key"),
  );
  expect(await rowsOf(setup)).toEqual([]);
});

test("a takeover tells the manager contacts of the customer, in their language, and nobody else", async () => {
  const setup = await licensed();
  await addContact(harness, setup.license, { email: "boss@globex.test", locale: "es" });
  await addContact(harness, setup.license, { email: "viewer@globex.test", portalRole: "viewer" });
  const instance = await newInstance();
  await activate(setup, instance, { epoch: 2 });
  expect(await mailsOf(harness, setup.scope.vendorId)).toEqual([]);
  harness.clock.advance(1000);
  expect((await activate(setup, instance, { epoch: 3, takeover: true })).status).toBe(200);
  const mails = await mailsOf(harness, setup.scope.vendorId);
  expect(mails).toHaveLength(1);
  expect(mails[0]?.to).toBe("boss@globex.test");
  expect(mails[0]?.subject).toContain("otro servidor");
  expect(mails[0]?.text).toContain("build-01.internal");
});

function leafClaimsOf(bundle: string): Record<string, unknown> {
  const payload = parseBundle(bundle, "license+jwt").leaf.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

test("activation and refresh answer documents bound to the request: req is the JWS or the MK-SIG1 canon fingerprint", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const token = await activationRequest(setup, instance);
  const activated = (await activateWith(token)).json as { bundle: string };
  expect(leafClaimsOf(activated.bundle).req).toBe(await requestFingerprint(token));
  expect(leafClaimsOf(activated.bundle).nbf).toBe((leafClaimsOf(activated.bundle).iat as number) - SECONDS.day);
  harness.clock.advance(1000);
  const path = "/v1/instance/refresh";
  const body = JSON.stringify({});
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}${path}`,
    body,
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: now(),
  });
  const refreshed = (await harness.request(null, "POST", path, {}, { headers })).json as { bundle: string };
  const canon = await instanceRequestFingerprint({ method: "POST", url: `${PUBLIC_URL}${path}`, body, headers });
  expect(leafClaimsOf(refreshed.bundle).req).toBe(canon);
});

test("after the issuer is revoked, a deactivated activation and an epoch_conflict copy get the re-signed document (T2-004)", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const restored = await newInstance();
  const removed = await newInstance();
  const { bundle } = (await activate(setup, restored)).json as { bundle: string };
  const kept = ((await activate(setup, removed)).json as { bundle: string }).bundle;
  harness.clock.advance(1000);
  await signed(setup, removed, { path: "/v1/instance/deactivate" });
  nextMinute();
  const revoked = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  expect(revoked.status).toBe(200);
  nextMinute();
  const copy = (await refresh(setup, restored, { epoch: 1 })).json as Record<string, unknown>;
  expect(copy).toMatchObject({ serverStatus: "active", reason: "epoch_conflict", changed: true });
  expect(leafClaimsOf(copy.bundle as string).iss).not.toBe(leafClaimsOf(bundle).iss);
  expect(leafClaimsOf(copy.bundle as string).exp).toBe(leafClaimsOf(bundle).exp);
  const beat = (await signed(setup, removed, { path: "/v1/instance/heartbeat", body: { usage: {} } })).json;
  expect(beat).toMatchObject({ serverStatus: "ended", reason: "deactivated", changed: true });
  nextMinute();
  const ended = (await refresh(setup, removed)).json as Record<string, unknown>;
  expect(ended).toMatchObject({ serverStatus: "ended", reason: "deactivated", changed: true });
  expect(leafClaimsOf(ended.bundle as string).iss).not.toBe(leafClaimsOf(kept).iss);
  expect(leafClaimsOf(ended.bundle as string).features).toEqual(leafClaimsOf(kept).features);
});

test("a takeover compares its iat with the last accepted request, not with the heartbeats of the original (T2-008)", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activate(setup, instance);
  const requestedAt = now();
  harness.clock.advance(10_000);
  const beat = await signed(setup, instance, { path: "/v1/instance/heartbeat", body: { usage: {} } });
  expect(beat.status).toBe(200);
  harness.clock.advance(10_000);
  const takeover = await activate(setup, instance, { epoch: 1, takeover: true, iat: requestedAt + 5 });
  expect(takeover.status).toBe(200);
  const stale = await activate(setup, instance, { epoch: 2, takeover: true, iat: requestedAt + 5 });
  expect(stale.status).toBe(409);
});
