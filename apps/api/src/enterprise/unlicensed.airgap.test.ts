import { afterEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { airgapBatches, relays } from "@marquekey/db/enterprise/airgap";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { LICENSE_TYP } from "@marquekey/format/schemas";
import { createDeactivationRequest, createRefreshRequest, parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { SECONDS } from "@marquekey/platform/time";
import { count, eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { sha256Hex } from "../infra/encoding.ts";
import { type Request, useHarness } from "../infra/testing.ts";
import { endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_airgap");
const lab = unlicensedLab(harness);
const { licensed, now, activationRequest } = activationFixtures(harness);

afterEach(lab.reset);

interface Entry {
  ok: boolean;
  code?: string;
  bundle?: string;
}

const entriesOf = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Entry);

const fileOf = (lines: readonly string[]) => `${lines.join("\n")}\n`;

const upload = (setup: Licensed, lines: readonly string[], request: Request = harness.request) =>
  request(setup.owner, "POST", "/v1/airgap/batches", { productId: setup.scope.productId, file: fileOf(lines) });

async function resultOf(setup: Licensed, response: { status: number; json: unknown }, request: Request) {
  expect(response.status).toBe(201);
  const { id } = response.json as { id: string };
  const result = await request(setup.owner, "GET", `/v1/airgap/batches/${id}/result`);
  expect(result.status).toBe(200);
  return entriesOf(result.text);
}

const refreshToken = (setup: Licensed, instance: Instance) =>
  createRefreshRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });

const deactivationToken = (setup: Licensed, instance: Instance) =>
  createDeactivationRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });

async function offlineDocument(setup: Licensed, instance: Instance, request: Request = harness.request) {
  const signed = await activationRequest(setup, instance);
  const response = await request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request: signed.token,
  });
  expect(response.status, response.text).toBe(201);
  return (response.json as { bundle: string }).bundle;
}

const rows = async (setup: Licensed) => ({
  activations: (
    await harness.db.select({ n: count() }).from(activations).where(eq(activations.licenseId, setup.license.id))
  )[0]?.n,
  batches: (
    await harness.db.select({ n: count() }).from(airgapBatches).where(eq(airgapBatches.vendorId, setup.scope.vendorId))
  )[0]?.n,
  relays: (await harness.db.select({ n: count() }).from(relays).where(eq(relays.vendorId, setup.scope.vendorId)))[0]?.n,
});

const leafOf = (bundle: string) =>
  parseCompactJws(parseBundle(bundle, LICENSE_TYP).leaf, LICENSE_TYP).payload as { iat: number; exp: number };

async function relayKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return { publicKey: Buffer.from(raw).toString("base64url"), privateKey: pair.privateKey };
}

async function signedFile(tokens: readonly string[], relayId: string, key: Awaited<ReturnType<typeof relayKey>>) {
  const lines = tokens.map((token) => `${JSON.stringify({ request: token })}\n`).join("");
  const exportedAt = harness.clock.now().toISOString();
  const canon = ["MK-RELAY1", relayId, exportedAt, "", await sha256Hex(lines)].join("\n");
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(canon));
  return `${lines}${JSON.stringify({ relay: relayId, exportedAt, signature: Buffer.from(signature).toString("base64url") })}\n`;
}

test("single requests by file or text keep working without activations.airgapped", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const locked = await lab.lock();
  const before = await rows(setup);
  const bundle = await offlineDocument(setup, await newInstance(), locked.app.request);
  expect(leafOf(bundle).exp).toBeGreaterThan(leafOf(bundle).iat);
  expect((await rows(setup)).activations).toBe((before.activations ?? 0) + 1);
});

test("a batch of only renewals and deactivations of existing activations is processed without activations.airgapped", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const stays = await newInstance();
  const leaves = await newInstance();
  await offlineDocument(setup, stays);
  await offlineDocument(setup, leaves);
  const locked = await lab.lock();
  harness.clock.advance(60_000);
  const lines = [(await refreshToken(setup, stays)).token, (await deactivationToken(setup, leaves)).token];
  const entries = await resultOf(setup, await upload(setup, lines, locked.app.request), locked.app.request);
  expect(entries.map((entry) => entry.ok)).toEqual([true, true]);
  const rowsAfter = await harness.db.select().from(activations).where(eq(activations.licenseId, setup.license.id));
  expect(rowsAfter).toHaveLength(2);
  expect(rowsAfter.filter((row) => row.status === "deactivated")).toHaveLength(1);
});

test("new activations inside a batch answer feature_not_licensed by line and create nothing", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const known = await newInstance();
  await offlineDocument(setup, known);
  const locked = await lab.lock();
  const before = await rows(setup);
  harness.clock.advance(60_000);
  const lines = [
    (await activationRequest(setup, await newInstance())).token,
    (await refreshToken(setup, known)).token,
    (await activationRequest(setup, await newInstance())).token,
  ];
  const entries = await resultOf(setup, await upload(setup, lines, locked.app.request), locked.app.request);
  expect(entries.map((entry) => [entry.ok, entry.code])).toEqual([
    [false, "feature_not_licensed"],
    [true, undefined],
    [false, "feature_not_licensed"],
  ]);
  expect((await rows(setup)).activations).toBe(before.activations ?? 0);
});

test("registering new relays answers 403 without activations.airgapped", async () => {
  const setup = await licensed();
  const locked = await lab.lock();
  const before = await rows(setup);
  const refused = await locked.app.request(setup.owner, "POST", "/v1/relays", {
    productId: setup.scope.productId,
    name: "Plant",
    publicKey: (await relayKey()).publicKey,
  });
  expectNotLicensed(refused, "activations.airgapped");
  expect((await rows(setup)).relays).toBe(before.relays ?? 0);
});

test("a relay already registered keeps serving the bundles it imported without activations.airgapped", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const key = await relayKey();
  const registered = await harness.request(setup.owner, "POST", "/v1/relays", {
    productId: setup.scope.productId,
    name: "Plant",
    publicKey: key.publicKey,
  });
  expect(registered.status, registered.text).toBe(201);
  const relayId = (registered.json as { id: string }).id;
  const instance = await newInstance();
  const first = await activationRequest(setup, instance);
  const imported = await harness.request(setup.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file: await signedFile([first.token], relayId, key),
  });
  expect(imported.status, imported.text).toBe(201);
  const locked = await lab.lock();
  expect((await locked.app.request(setup.owner, "GET", `/v1/relays/${relayId}/config`)).status).toBe(200);
  harness.clock.advance(60_000);
  const renewal = await refreshToken(setup, instance);
  const response = await locked.app.request(setup.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file: await signedFile([renewal.token], relayId, key),
  });
  const entries = await resultOf(setup, response, locked.app.request);
  expect(entries.map((entry) => entry.ok)).toEqual([true]);
  const [relay] = await harness.db.select().from(relays).where(eq(relays.id, relayId));
  expect(relay?.lastExportAt).not.toBeNull();
});

test("offline_document_seconds above issuer.maxDocumentDays is cut in new documents and the issued ones stay", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 500 * SECONDS.day, maxActivations: 3 } });
  await makeVendorSetting(setup.ctx, { key: "issuer.certificateDays", value: 700 });
  await makeVendorSetting(setup.ctx, { key: "airgapped.documentMaxSeconds", value: 450 * SECONDS.day });
  harness.clock.advance(2 * SECONDS.day * 1000);
  const licensedBundle = await offlineDocument(setup, await newInstance());
  const issued = leafOf(licensedBundle);
  expect(issued.exp - issued.iat).toBe(450 * SECONDS.day);
  await makeVendorSetting(setup.ctx, { key: "issuer.maxDocumentDays", value: 100 });
  const locked = await lab.lock();
  const cut = leafOf(await offlineDocument(setup, await newInstance(), locked.app.request));
  expect(cut.exp - cut.iat).toBe(100 * SECONDS.day);
  expect(issued.exp - issued.iat).toBe(450 * SECONDS.day);
});

test("an end customer instance keeps refreshing without activations.airgapped", async () => {
  const setup = await licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await lab.lock();
  await customer.refresh(locked.app.request);
});
