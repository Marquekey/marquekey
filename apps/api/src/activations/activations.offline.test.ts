import { expect, test } from "bun:test";
import { activations, offlineRequests } from "@marquekey/db/activations";
import { licenseDocuments, licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { plans } from "@marquekey/db/plans";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { usageReports } from "@marquekey/db/usage";
import {
  createActivationQr,
  createDeactivationRequest,
  createRefreshQr,
  createRefreshRequest,
  parseBundle,
  parseCompactJws,
  signInstanceRequest,
} from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { type TestResponse, useHarness } from "../infra/testing.ts";
import { markRestored } from "../instance-backups/instance-backups.restore.ts";
import { PLAN_LIFE } from "../licenses/testing/licenses.fixtures.ts";
import { settledLimits } from "../usage/usage.limits.ts";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  licenseKeyHash,
  newInstance,
  newLicenseKey,
  OPERATOR,
} from "./testing/activations.fixtures.ts";

const harness = useHarness("activations_offline");
const DAY_MS = SECONDS.day * 1000;
const OFFLINE_LIFE = 90 * SECONDS.day;
const PUBLIC_URL = "http://localhost";
const { licensed: licensedWith, now, activationRequest, rowsOf, eventRowsOf } = activationFixtures(harness);

interface Issued {
  activationId: string;
  bundle: string;
  renewAfter: string;
}

function licensed(input: Parameters<typeof licensedWith>[0] = {}) {
  return licensedWith({ ...input, plan: { offlineDocumentSeconds: OFFLINE_LIFE, ...input.plan } });
}

async function refreshRequest(
  setup: Licensed,
  instance: Instance,
  input: { epoch?: number; takeover?: boolean; iat?: number; sub?: string; usage?: Record<string, number> } = {},
) {
  return createRefreshRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: input.sub ?? setup.license.id,
    epoch: input.epoch ?? 0,
    takeover: input.takeover,
    ...(input.usage === undefined ? {} : { usage: input.usage }),
    now: input.iat ?? now(),
  });
}

function upload(setup: Licensed, path: string, request: string): Promise<TestResponse> {
  return harness.request(setup.owner, "POST", path, { request });
}

function activateOffline(setup: Licensed, request: string) {
  return upload(setup, `/v1/licenses/${setup.license.id}/offline-activations`, request);
}

async function activated(setup: Licensed, instance: Instance, input: Parameters<typeof activationRequest>[2] = {}) {
  const response = await activateOffline(setup, (await activationRequest(setup, instance, input)).token);
  expect(response.status).toBe(201);
  return response.json as Issued;
}

function leafOf(bundle: string) {
  const { leaf } = parseBundle(bundle, "license+jwt");
  return parseCompactJws(leaf, "license+jwt").payload as { iat: number; exp: number; req?: string; jti: string };
}

async function uploadsOf(setup: Licensed) {
  return harness.db.select().from(offlineRequests).where(eq(offlineRequests.vendorId, setup.scope.vendorId));
}

test("an activation request file activates the instance with a bundle bound to the request and the offline life", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const request = await activationRequest(setup, instance, { version: "3.2.0", usage: { seats: 4 } });
  harness.clock.advance(2 * DAY_MS);
  const response = await activateOffline(setup, request.token);
  expect(response.status).toBe(201);
  const body = response.json as Issued;
  const verified = await verifyBundle(body.bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: now(),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [request.fingerprint] },
  });
  expect(verified.state.result).toBe("valid");
  const leaf = leafOf(body.bundle);
  expect(leaf.req).toBe(request.fingerprint);
  expect(leaf.exp - leaf.iat).toBe(OFFLINE_LIFE);
  const [row] = await rowsOf(setup);
  expect(row).toMatchObject({
    id: body.activationId,
    instanceJkt: instance.jkt,
    isOffline: true,
    status: "active",
    hostname: "build-01.internal",
    version: "3.2.0",
    lastIpTruncated: null,
  });
  const [document] = await harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.jti, leaf.jti));
  expect(document?.req).toBe(request.fingerprint);
  const [usage] = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, body.activationId));
  expect(usage).toMatchObject({ source: "offline", usage: { seats: 4 } });
  expect(usage?.reportedAt.getTime()).toBe((now() - 2 * SECONDS.day) * 1000);
  const [issued] = await eventRowsOf(setup, "activation.offline_issued");
  expect(issued).toMatchObject({ actorType: "user", data: { activationId: body.activationId, jti: leaf.jti } });
  expect(await uploadsOf(setup)).toMatchObject([
    {
      kind: "activation",
      requestHash: Buffer.from(request.fingerprint, "base64url").toString("hex"),
      result: { activationId: body.activationId, jti: leaf.jti },
    },
  ]);
  expect(harness.requestLogs.at(-1)).toMatchObject({ requestBody: { request: "[redacted]" } });
});

test("an online activation keeps the online life while the offline one gets the offline life", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const request = await activationRequest(setup, await newInstance());
  const online = await harness.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(online.status).toBe(201);
  const onlineLeaf = leafOf((online.json as Issued).bundle);
  expect(onlineLeaf.exp - onlineLeaf.iat).toBe(PLAN_LIFE);
  expect(onlineLeaf.req).toBe(request.fingerprint);
  const offlineLeaf = leafOf((await activated(setup, await newInstance())).bundle);
  expect(offlineLeaf.exp - offlineLeaf.iat).toBe(OFFLINE_LIFE);
});

test("a plan without an offline life signs offline documents with its document life", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: null } });
  const leaf = leafOf((await activated(setup, await newInstance())).bundle);
  expect(leaf.exp - leaf.iat).toBe(PLAN_LIFE);
});

test("an activation request arrives as a QR text too", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const qr = await createActivationQr({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    mode: "test",
    credential: { licenseKey: setup.licenseKey },
    epoch: 0,
    now: now(),
  });
  const response = await activateOffline(setup, `${qr.qr}\n`);
  expect(response.status).toBe(201);
  expect(leafOf((response.json as Issued).bundle).req).toBe(qr.fingerprint);
  const broken = await activateOffline(setup, `${qr.qr.slice(0, -4)}`);
  expect(broken.status).toBe(400);
  expect(broken.json).toMatchObject({ code: "invalid_request", cause: "malformed" });
});

test("the same request is processed once: a second upload is rejected and signs nothing", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const request = await activationRequest(setup, instance);
  expect((await activateOffline(setup, request.token)).status).toBe(201);
  const repeated = await activateOffline(setup, request.token);
  expect(repeated.status).toBe(409);
  expect(repeated.json).toMatchObject({ code: "replayed_request" });
  expect(await eventRowsOf(setup, "activation.offline_issued")).toHaveLength(1);
  expect(await uploadsOf(setup)).toHaveLength(1);
  const online = await harness.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(online.json).toMatchObject({ code: "replayed_request" });
});

test("a request older than the vendor setting or than its file life is rejected", async () => {
  const setup = await licensed();
  const weekOld = await activationRequest(setup, await newInstance(), { iat: now() - 7 * SECONDS.day });
  const expired = await activateOffline(setup, weekOld.token);
  expect(expired.status).toBe(400);
  expect(expired.json).toMatchObject({
    code: "invalid_request",
    cause: "expired_request",
    message: "the offline request is older than the oldest one accepted; generate a new one",
  });
  await makeVendorSetting(setup.ctx, { key: "offline.requestMaxAgeSeconds", value: SECONDS.hour });
  const twoHours = await activationRequest(setup, await newInstance(), { iat: now() - 2 * SECONDS.hour });
  const old = await activateOffline(setup, twoHours.token);
  expect(old.status).toBe(400);
  expect(old.json).toMatchObject({
    code: "invalid_request",
    cause: "expired_request",
    message: "the offline request is older than the oldest one accepted; generate a new one",
  });
  const future = await activationRequest(setup, await newInstance(), { iat: now() + SECONDS.hour });
  expect((await activateOffline(setup, future.token)).json).toMatchObject({ cause: "expired_request" });
  expect(await rowsOf(setup)).toHaveLength(0);
});

test("a request made with the key of another license, a rotated key or the stored hash answers license_mismatch", async () => {
  const setup = await licensed();
  const other = await licensed();
  const foreign = await activationRequest(setup, await newInstance(), { licenseKey: other.licenseKey });
  const mismatch = await activateOffline(setup, foreign.token);
  expect(mismatch.status).toBe(422);
  expect(mismatch.json).toMatchObject({ code: "license_mismatch" });
  const rotatedKey = newLicenseKey();
  await makeLicenseKey(setup.ctx, { license: setup.license, keyHash: licenseKeyHash(rotatedKey), status: "rotated" });
  const rotated = await activationRequest(setup, await newInstance(), { licenseKey: rotatedKey });
  expect((await activateOffline(setup, rotated.token)).json).toMatchObject({ code: "license_mismatch" });
  const leaked = Buffer.from(licenseKeyHash(setup.licenseKey), "hex").toString("base64url");
  const fromBase = await activationRequest(setup, await newInstance(), { licenseKeyHash: leaked });
  expect((await activateOffline(setup, fromBase.token)).json).toMatchObject({ code: "license_mismatch" });
  await activated(setup, await newInstance());
  const unknown = await activationRequest(setup, await newInstance(), { licenseKey: "mk_lic_test_unknown" });
  expect((await activateOffline(setup, unknown.token)).json).toMatchObject({ code: "license_mismatch" });
});

test("the place limit applies to offline activations", async () => {
  const setup = await licensed({ plan: { maxActivations: 1 } });
  await activated(setup, await newInstance());
  const full = await activateOffline(setup, (await activationRequest(setup, await newInstance())).token);
  expect(full.status).toBe(409);
  expect(full.json).toMatchObject({ code: "instance_limit_reached" });
});

test("a refresh request file renews the document of the activation with the request bound to it", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const first = await activated(setup, instance);
  harness.clock.advance(10 * DAY_MS);
  const request = await refreshRequest(setup, instance, { usage: { seats: 9 } });
  const response = await upload(setup, `/v1/activations/${first.activationId}/offline-refresh`, request.token);
  expect(response.status).toBe(200);
  const body = response.json as Issued;
  expect(body.activationId).toBe(first.activationId);
  const leaf = leafOf(body.bundle);
  expect(leaf.req).toBe(request.fingerprint);
  expect(leaf.iat).toBe(now());
  expect(leaf.exp - leaf.iat).toBe(OFFLINE_LIFE);
  const reports = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, first.activationId));
  expect(reports.map((report) => report.source)).toEqual(["offline"]);
  expect(harness.requestLogs.at(-1)).toMatchObject({ requestBody: { request: "[redacted]" } });
  const [refreshed] = await eventRowsOf(setup, "activation.offline_refreshed");
  expect(refreshed?.data).toMatchObject({ activationId: first.activationId, jti: leaf.jti });
  const qr = await createRefreshQr({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });
  const fromQr = await upload(setup, `/v1/activations/${first.activationId}/offline-refresh`, qr.qr);
  expect(leafOf((fromQr.json as Issued).bundle).req).toBe(qr.fingerprint);
});

test("a refresh request of another license or instance is rejected", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  const path = `/v1/activations/${activationId}/offline-refresh`;
  const otherLicense = await refreshRequest(setup, instance, { sub: "lic_01JB7Q0THER00000000000000" });
  const mismatch = await upload(setup, path, otherLicense.token);
  expect(mismatch.status).toBe(422);
  expect(mismatch.json).toMatchObject({ code: "license_mismatch" });
  const stranger = await upload(setup, path, (await refreshRequest(setup, await newInstance())).token);
  expect(stranger.status).toBe(422);
  expect(stranger.json).toMatchObject({ code: "instance_mismatch" });
  const activation = await activationRequest(setup, instance);
  expect((await upload(setup, path, activation.token)).json).toMatchObject({ code: "invalid_request" });
});

test("an offline takeover replaces the copy with the same 24 hour cap, and a request with another epoch conflicts", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await makeVendorSetting(setup.ctx, { key: "activations.takeoverMaxPer24h", value: 1 });
  const first = await activated(setup, instance);
  const path = `/v1/activations/${first.activationId}/offline-refresh`;
  harness.clock.advance(1000);
  const conflict = await upload(setup, path, (await refreshRequest(setup, instance, { epoch: 1 })).token);
  expect(conflict.status).toBe(409);
  expect(conflict.json).toMatchObject({ code: "epoch_conflict" });
  expect(await eventRowsOf(setup, "activation.epoch_conflict")).toHaveLength(1);
  harness.clock.advance(1000);
  const taken = await upload(setup, path, (await refreshRequest(setup, instance, { epoch: 1, takeover: true })).token);
  expect(taken.status).toBe(200);
  const replacement = (taken.json as Issued).activationId;
  expect(replacement).not.toBe(first.activationId);
  const rows = await rowsOf(setup);
  expect(rows.find((row) => row.id === first.activationId)?.status).toBe("deactivated");
  expect(rows.find((row) => row.id === replacement)).toMatchObject({ status: "active", epoch: 1, isOffline: true });
  const [takeover] = await eventRowsOf(setup, "activation.takeover");
  expect(takeover?.data).toMatchObject({
    activationId: replacement,
    previousActivationId: first.activationId,
    by: "offline",
  });
  harness.clock.advance(1000);
  const again = await activationRequest(setup, instance, { epoch: 2, takeover: true });
  const limited = await activateOffline(setup, again.token);
  expect(limited.status).toBe(429);
  expect(limited.json).toMatchObject({ code: "takeover_rate_limited" });
  const stale = await activationRequest(setup, instance, { epoch: 1, takeover: true });
  expect((await activateOffline(setup, stale.token)).json).toMatchObject({ code: "epoch_conflict" });
  harness.clock.advance(DAY_MS);
  const later = await activationRequest(setup, instance, { epoch: 2, takeover: true });
  const response = await activateOffline(setup, later.token);
  expect(response.status).toBe(200);
});

test("a deactivation request file deactivates the activation and the bundle is no longer served", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  const request = await createDeactivationRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });
  const response = await upload(setup, `/v1/activations/${activationId}/offline-deactivations`, request.token);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ id: activationId, status: "deactivated" });
  expect(harness.requestLogs.at(-1)).toMatchObject({ requestBody: { request: "[redacted]" } });
  const [deactivated] = await eventRowsOf(setup, "activation.deactivated");
  expect(deactivated).toMatchObject({ actorType: "user", data: { via: "offline", activationId } });
  const repeated = await upload(setup, `/v1/activations/${activationId}/offline-deactivations`, request.token);
  expect(repeated.json).toMatchObject({ code: "replayed_request" });
  const download = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/bundle`);
  expect(download.status).toBe(409);
  expect(download.json).toMatchObject({ code: "no_bundle" });
  const renewal = await upload(
    setup,
    `/v1/activations/${activationId}/offline-refresh`,
    (await refreshRequest(setup, instance)).token,
  );
  expect(renewal.json).toMatchObject({ code: "no_bundle" });
});

test("a deactivation request with another epoch changes nothing", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  const request = await createDeactivationRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 3,
    now: now(),
  });
  const response = await upload(setup, `/v1/activations/${activationId}/offline-deactivations`, request.token);
  expect(response.json).toMatchObject({ id: activationId, status: "active" });
  expect(await eventRowsOf(setup, "activation.deactivated")).toHaveLength(0);
});

test("downloading the bundle renews the terms without a new request and keeps the current one otherwise", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const first = await activated(setup, instance);
  const path = `/v1/activations/${first.activationId}/bundle`;
  const unchanged = await harness.request(setup.owner, "POST", path);
  expect(unchanged.status).toBe(200);
  expect(unchanged.text).toBe(first.bundle);
  expect(unchanged.headers.get("content-disposition")).toContain(`${first.activationId}.mkb`);
  await harness.db.update(licenses).set({ revision: 7 }).where(eq(licenses.id, setup.license.id));
  await harness.db
    .update(plans)
    .set({ graceSeconds: 2 * SECONDS.day })
    .where(eq(plans.id, setup.plan.id));
  harness.clock.advance(1000);
  const renewed = await harness.request(setup.owner, "POST", path);
  expect(renewed.status).toBe(200);
  expect(renewed.text).not.toBe(first.bundle);
  const leaf = leafOf(renewed.text) as ReturnType<typeof leafOf> & { grace: number };
  expect(leaf.grace).toBe(2 * SECONDS.day);
  expect(leaf.req).toBeUndefined();
  expect(leaf.exp - leaf.iat).toBe(OFFLINE_LIFE);
  const verified = await verifyBundle(renewed.text, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: now(),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect(verified.state.result).toBe("valid");
});

test("a license that is not active has no bundle to download nor offline documents", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  const download = await harness.request(setup.owner, "POST", `/v1/activations/${activationId}/bundle`);
  expect(download.status).toBe(409);
  expect(download.json).toMatchObject({ code: "no_bundle" });
  const renewal = await upload(
    setup,
    `/v1/activations/${activationId}/offline-refresh`,
    (await refreshRequest(setup, instance)).token,
  );
  expect(renewal.json).toMatchObject({ code: "license_suspended" });
  const activation = await activateOffline(setup, (await activationRequest(setup, await newInstance())).token);
  expect(activation.json).toMatchObject({ code: "license_suspended" });
});

test("another vendor cannot upload to the license nor download the bundle", async () => {
  const setup = await licensed();
  const other = await licensed();
  const { activationId } = await activated(setup, await newInstance());
  const foreign = await harness.request(other.owner, "POST", `/v1/activations/${activationId}/bundle`);
  expect(foreign.status).toBe(404);
  const request = await activationRequest(setup, await newInstance());
  const upload = await harness.request(other.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request: request.token,
  });
  expect(upload.status).toBe(404);
});

test("the vendor reaches an activation of a reseller only as far as its access lets it", async () => {
  const setup = await licensed();
  const activationOf = async (resellerId: string, vendorAccess: "full" | "aggregate") => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `activations-offline:${resellerId}`,
      tenant: { ...setup.scope, resellerId },
    });
    await makeReseller(ctx, { vendorAccess });
    const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
    const instance = await newInstance();
    const activation = await makeActivation(ctx, {
      license,
      instanceJkt: instance.jkt,
      instancePublicKey: instance.key.jwk.x,
      epoch: 0,
    });
    const { token } = await createDeactivationRequest({
      key: instanceKeyOf(instance),
      product: setup.scope.productId,
      sub: license.id,
      epoch: 0,
      now: now(),
    });
    return { id: activation.id, token };
  };
  const hidden = await activationOf("rsl_01JB7QRESE11ER0000000AG1", "aggregate");
  const deactivated = await harness.request(setup.owner, "POST", `/v1/activations/${hidden.id}/offline-deactivations`, {
    request: hidden.token,
  });
  expect(deactivated.status).toBe(404);
  expect((await harness.request(setup.owner, "POST", `/v1/activations/${hidden.id}/bundle`)).status).toBe(404);
  const [row] = await harness.db.select().from(activations).where(eq(activations.id, hidden.id));
  expect(row?.status).toBe("active");
  const shown = await activationOf("rsl_01JB7QRESE11ER0000000FU1", "full");
  const readOnly = await harness.request(setup.owner, "POST", `/v1/activations/${shown.id}/offline-deactivations`, {
    request: shown.token,
  });
  expect(readOnly.status).toBe(404);
});

test("while signing is paused an offline request answers issuer_unavailable and is not spent", async () => {
  const setup = await licensed();
  const request = await activationRequest(setup, await newInstance());
  await markRestored(harness.deps, { backupId: "bkp_offline", createdAt: harness.clock.now().toISOString() });
  const paused = await activateOffline(setup, request.token);
  expect(paused.status).toBe(503);
  expect(paused.json).toMatchObject({ code: "issuer_unavailable" });
  expect(await uploadsOf(setup)).toHaveLength(0);
  const pending = await harness.request(OPERATOR, "GET", "/v1/restores/pending");
  const restoreId = (pending.json as { restore: { id: string } }).restore.id;
  expect((await harness.request(OPERATOR, "POST", `/v1/restores/${restoreId}/trust-review`)).status).toBe(200);
  expect((await activateOffline(setup, request.token)).status).toBe(201);
});

test("a network activation request cannot be replayed as a file after its network life", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const instance = await newInstance();
  const request = await activationRequest(setup, instance);
  const online = await harness.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(online.status).toBe(201);
  harness.clock.advance(15 * 60 * 1000);
  const replayed = await activateOffline(setup, request.token);
  expect(replayed.status).toBe(409);
  expect(replayed.json).toMatchObject({ code: "replayed_request" });
  expect(await eventRowsOf(setup, "activation.offline_issued")).toHaveLength(0);
});

test("a refresh request older than the last accepted one renews the document but keeps the newer report and usage", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  const path = `/v1/activations/${activationId}/offline-refresh`;
  harness.clock.advance(DAY_MS);
  const older = await refreshRequest(setup, instance, { usage: { seats: 1 } });
  harness.clock.advance(1000);
  const newer = await refreshRequest(setup, instance, { usage: { seats: 7 } });
  expect((await upload(setup, path, newer.token)).status).toBe(200);
  const stale = await upload(setup, path, older.token);
  expect(stale.status).toBe(200);
  expect(leafOf((stale.json as Issued).bundle).req).toBe(older.fingerprint);
  const reports = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId));
  expect(reports.map((report) => report.usage)).toEqual([{ seats: 7 }]);
  const [row] = await rowsOf(setup);
  expect(row?.lastSignatureAt?.getTime()).toBe(now() * 1000);
});

test("a refresh request signed in the same second as the activation records its usage, and its replay is refused", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance);
  const path = `/v1/activations/${activationId}/offline-refresh`;
  const first = await refreshRequest(setup, instance, { usage: { seats: 3 } });
  expect((await upload(setup, path, first.token)).status).toBe(200);
  const replayed = await upload(setup, path, first.token);
  expect(replayed.status).toBe(409);
  expect(replayed.json).toMatchObject({ code: "replayed_request" });
  const second = await refreshRequest(setup, instance, { usage: { seats: 4 } });
  expect((await upload(setup, path, second.token)).status).toBe(200);
  const reports = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId));
  expect(reports.map((report) => report.usage)).toEqual([{ seats: 3 }, { seats: 4 }]);
});

test("usage of a request signed slightly in the future is reported at the time it arrived", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  const { activationId } = await activated(setup, instance, { iat: now() + 120, usage: { seats: 2 } });
  const [report] = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, activationId));
  expect(report?.reportedAt.getTime()).toBe(now() * 1000);
});

test("an activation that renews online again is no longer marked offline", async () => {
  const setup = await licensed();
  const instance = await newInstance();
  await activated(setup, instance);
  expect((await rowsOf(setup))[0]?.isOffline).toBe(true);
  harness.clock.advance(1000);
  const online = await harness.request(null, "POST", "/v1/instance/activate", {
    request: (await activationRequest(setup, instance)).token,
  });
  expect(online.status).toBe(200);
  expect((await rowsOf(setup))[0]?.isOffline).toBe(false);
});

test("a heartbeat that crosses a limit and an offline refresh of the same license, together 50 times, never deadlock", async () => {
  const setup = await licensed({ plan: { maxActivations: 2 } });
  const online = await newInstance();
  const offline = await newInstance();
  const activatedOnline = await harness.request(null, "POST", "/v1/instance/activate", {
    request: (await activationRequest(setup, online)).token,
  });
  expect(activatedOnline.status).toBe(201);
  const { activationId } = await activated(setup, offline);
  const heartbeat = async (seats: number) => {
    const body = { usage: { seats } };
    const headers = await signInstanceRequest({
      method: "POST",
      url: `${PUBLIC_URL}/v1/instance/heartbeat`,
      body: JSON.stringify(body),
      license: setup.license.id,
      epoch: 0,
      jwk: online.key.jwk,
      privateKey: online.key.signingKey,
      now: now(),
    });
    return harness.request(null, "POST", "/v1/instance/heartbeat", body, { headers });
  };
  const statuses: number[] = [];
  for (let round = 0; round < 50; round++) {
    harness.clock.advance(61_000);
    const request = await refreshRequest(setup, offline, { usage: { seats: 0, "sso.users": round } });
    const replies = await Promise.all([
      heartbeat(round % 2 === 0 ? 30 : 1),
      upload(setup, `/v1/activations/${activationId}/offline-refresh`, request.token),
    ]);
    statuses.push(...replies.map((reply) => reply.status));
  }
  await settledLimits();
  expect(statuses.filter((status) => status !== 200)).toEqual([]);
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, setup.license.id));
  expect(license?.overLimit).toBeNull();
}, 120_000);

test("an offline activation with an Idempotency-Key whose terms do not fit a document still notifies the vendor", async () => {
  const setup = await licensed();
  await harness.db
    .update(licenses)
    .set({ metadata: { notes: "n".repeat(4_200) }, revision: 2 })
    .where(eq(licenses.id, setup.license.id));
  const request = (await activationRequest(setup, await newInstance())).token;
  const response = await harness.request(
    setup.owner,
    "POST",
    `/v1/licenses/${setup.license.id}/offline-activations`,
    { request },
    { headers: { "idempotency-key": "offline-too-large" } },
  );
  expect(response.json).toMatchObject({ code: "issuer_unavailable" });
  expect((await eventRowsOf(setup, "license.document_rejected")).map((event) => event.data)).toEqual([
    { licenseId: setup.license.id, cause: "too_large", resellerId: null, issuerKid: null },
  ]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(
        eq(notificationEvents.vendorId, setup.scope.vendorId),
        eq(notificationEvents.type, "license.document_rejected"),
      ),
    );
  expect(notices).toHaveLength(1);
});
