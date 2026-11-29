import { afterEach, expect, test } from "bun:test";
import vector from "@marquekey/contracts/instance/relay.vector.json" with { type: "json" };
import { airgapBatches, relays } from "@marquekey/db/enterprise/airgap";
import { instanceLicense } from "@marquekey/db/instance";
import { COMPOSITE_BYTES, createRefreshRequest, generateSigningKey, signComposite } from "@marquekey/format/sign";
import { eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  newInstance,
} from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { sha256Hex } from "../../infra/encoding.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { relayFileOf } from "./airgap.relays.ts";

const harness = useHarness("airgap_relays");
const MLDSA_PUBLIC_KEY_BYTES = COMPOSITE_BYTES.publicKey - 32;
const { licensed, now, activationRequest } = activationFixtures(harness);

type Issuer = Awaited<ReturnType<typeof startMarquekeyIssuer>>;
const issuers: Issuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers.length = 0;
  await harness.db.delete(instanceLicense);
});

interface RelayKey {
  publicKey: string;
  seed: string;
}

interface Registered {
  id: string;
  lastExportAt: string | null;
  lastImportAt: string | null;
  licenseIds: string[];
}

function relayKey(): Promise<RelayKey> {
  return generateSigningKey();
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
}

function register(setup: Licensed, key: RelayKey, extra: Record<string, unknown> = {}) {
  return harness.request(setup.owner, "POST", "/v1/relays", {
    productId: setup.scope.productId,
    name: "Plant",
    publicKey: key.publicKey,
    ...extra,
  });
}

async function registered(setup: Licensed, key: RelayKey) {
  const response = await register(setup, key);
  expect(response.status).toBe(201);
  return response.json as Registered;
}

interface SignedFile {
  tokens: readonly string[];
  relayId: string;
  key: RelayKey;
  lastImportAt?: string;
}

async function signedFile(input: SignedFile) {
  const { tokens, relayId, key, lastImportAt } = input;
  const lines = tokens.map((token) => `${JSON.stringify({ request: token })}\n`).join("");
  const exportedAt = harness.clock.now().toISOString();
  const canon = ["MK-RELAY1", relayId, exportedAt, lastImportAt ?? "", await sha256Hex(lines)].join("\n");
  const signature = await signComposite(key.seed, "relay-batch:v1", new TextEncoder().encode(canon));
  const trailer = {
    relay: relayId,
    exportedAt,
    ...(lastImportAt === undefined ? {} : { lastImportAt }),
    signature,
  };
  return `${lines}${JSON.stringify(trailer)}\n`;
}

function upload(setup: Licensed, file: string, app: Pick<typeof harness, "request"> = harness) {
  return harness === app
    ? harness.request(setup.owner, "POST", "/v1/airgap/batches", { productId: setup.scope.productId, file })
    : app.request(setup.owner, "POST", "/v1/airgap/batches", { productId: setup.scope.productId, file });
}

function refreshToken(setup: Licensed, instance: Instance) {
  return createRefreshRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch: 0,
    now: now(),
  });
}

function entriesOf(text: string) {
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { ok: boolean; code?: string; bundle?: string; activationId?: string });
}

test("a vendor registers a relay, sees it in the list and downloads its config", async () => {
  const setup = await licensed();
  const key = await relayKey();
  const relay = await registered(setup, key);
  const listed = await harness.request(setup.owner, "GET", `/v1/relays?productId=${setup.scope.productId}`);
  expect((listed.json as { data: Registered[] }).data.map((row) => row.id)).toEqual([relay.id]);
  const config = await harness.request(setup.owner, "GET", `/v1/relays/${relay.id}/config`);
  expect(config.status).toBe(200);
  expect(config.json).toMatchObject({
    relayId: relay.id,
    productId: setup.scope.productId,
    mode: "test",
    documentMode: "test",
    publicKey: key.publicKey,
    renewSeconds: 3_600,
    warnSeconds: 432_000,
    requestMaxAgeSeconds: 604_800,
    maxInstances: 10_000,
    batchMaxRequests: 1_000,
  });
  expect((config.json as { roots: string[] }).roots).toHaveLength(1);
});

test("a relay key of another vendor neither blocks nor reveals that relay", async () => {
  const setup = await licensed();
  const other = await licensed();
  const key = await relayKey();
  await registered(other, key);
  const same = await register(setup, key);
  expect(same.status).toBe(201);
});

test("a repeated key, a foreign license and a foreign relay are refused", async () => {
  const setup = await licensed();
  const other = await licensed();
  const key = await relayKey();
  const relay = await registered(setup, key);
  const repeated = await register(setup, key);
  expect([repeated.status, (repeated.json as { code: string }).code]).toEqual([409, "relay_key_taken"]);
  const foreign = await register(setup, await relayKey(), { licenseIds: [other.license.id] });
  expect(foreign.status).toBe(404);
  expect((await harness.request(other.owner, "GET", `/v1/relays/${relay.id}/config`)).status).toBe(404);
  const live: TestPrincipal = { ...setup.owner, mode: "live" };
  expect((await harness.request(live, "GET", `/v1/relays/${relay.id}/config`)).status).toBe(404);
  for (const publicKey of ["short", "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", key.publicKey.slice(1)]) {
    const malformed = await register(setup, { ...key, publicKey });
    expect(malformed.status).toBe(400);
  }
});

test("PQ 6.6: a relay key whose Ed25519 half fails the strict precheck is refused at registration", async () => {
  const setup = await licensed();
  const key = await relayKey();
  const mldsaHalf = Buffer.from(key.publicKey, "base64url").subarray(0, MLDSA_PUBLIC_KEY_BYTES);
  for (const ed25519Half of [Buffer.concat([Buffer.of(1), Buffer.alloc(31)]), Buffer.alloc(32, 0xff)]) {
    const publicKey = Buffer.concat([mldsaHalf, ed25519Half]).toString("base64url");
    const refused = await register(setup, { ...key, publicKey });
    expect([refused.status, refused.json]).toMatchObject([400, { code: "invalid_request", setting: "publicKey" }]);
  }
  expect(await harness.db.select().from(relays).where(eq(relays.vendorId, setup.scope.vendorId))).toHaveLength(0);
});

test("a signed batch names its relay and moves its dates, and the answer carries the activation id", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const key = await relayKey();
  const relay = await registered(setup, key);
  const instance = await newInstance();
  const { token } = await activationRequest(setup, instance);
  const lastImportAt = new Date(harness.clock.now().getTime() - 60_000).toISOString();
  const file = await signedFile({ tokens: [token], relayId: relay.id, key, lastImportAt });
  const response = await upload(setup, file);
  expect(response.status).toBe(201);
  const { id } = response.json as { id: string };
  expect(response.json).toMatchObject({ requestCount: 1, okCount: 1, errorCount: 0 });
  const [batch] = await harness.db.select().from(airgapBatches).where(eq(airgapBatches.id, id));
  expect(batch?.relayId).toBe(relay.id);
  const [row] = await harness.db.select().from(relays).where(eq(relays.id, relay.id));
  expect(row?.lastExportAt?.toISOString()).toBe(harness.clock.now().toISOString());
  expect(row?.lastImportAt?.toISOString()).toBe(lastImportAt);
  const result = await harness.request(setup.owner, "GET", `/v1/airgap/batches/${id}/result`);
  const [entry] = entriesOf(result.text);
  expect(entry?.activationId).toStartWith("act_");
  expect(entry?.bundle).toBeString();
});

test("a batch with a broken signature, of another relay or of another product processes nothing", async () => {
  const setup = await licensed();
  const other = await licensed();
  const key = await relayKey();
  const relay = await registered(setup, key);
  const { token } = await activationRequest(setup, await newInstance());
  const signed = await signedFile({ tokens: [token], relayId: relay.id, key });
  const tampered = signed.replace(token, `${token.slice(0, -4)}AAAA`);
  const failures = [
    await upload(setup, tampered),
    await upload(setup, await signedFile({ tokens: [token], relayId: relay.id, key: await relayKey() })),
    await upload(other, signed),
    await upload(setup, `${JSON.stringify({ request: token })}\n{"relay":"rly_x"}\n`),
  ];
  expect(failures.map((failure) => failure.status)).toEqual([422, 422, 422, 422]);
  expect(failures.map((failure) => (failure.json as { code: string }).code)).toEqual(
    Array(4).fill("relay_signature_invalid"),
  );
  expect(await harness.db.select().from(airgapBatches).where(eq(airgapBatches.vendorId, setup.scope.vendorId))).toEqual(
    [],
  );
});

test("the server reads the shared vector of the relay export and refuses its altered files", async () => {
  const setup = await licensed();
  const [entry] = vector.exports;
  if (!entry) {
    throw new Error("the vector has no export");
  }
  await harness.db.insert(relays).values({
    id: entry.relay,
    ...setup.scope,
    name: "Vector",
    publicKey: vector.publicKey,
    createdAt: harness.clock.now(),
  });
  try {
    for (const exported of vector.exports) {
      const read = await relayFileOf(harness.db, setup.scope, exported.file);
      expect(read.requests).toBe(exported.lines);
      expect(read.relay).toEqual({
        id: exported.relay,
        exportedAt: new Date(exported.exportedAt),
        lastImportAt: exported.lastImportAt === "" ? null : new Date(exported.lastImportAt),
      });
    }
    for (const invalid of vector.invalid) {
      const failure = await relayFileOf(harness.db, setup.scope, invalid.file).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "relay_signature_invalid" });
    }
  } finally {
    await harness.db.delete(relays).where(eq(relays.id, entry.relay));
  }
});

test("without activations.airgapped a relay file renews, new activations answer by line and no relay is registered", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const key = await relayKey();
  const relay = await registered(setup, key);
  const instance = await newInstance();
  const first = await activationRequest(setup, instance);
  const opened = await upload(setup, await signedFile({ tokens: [first.token], relayId: relay.id, key }));
  expect(opened.status).toBe(201);
  const app = await lockedApp();
  expect((await app.request(setup.owner, "GET", `/v1/relays/${relay.id}/config`)).status).toBe(200);
  const refused = await app.request(setup.owner, "POST", "/v1/relays", {
    productId: setup.scope.productId,
    name: "Second",
    publicKey: (await relayKey()).publicKey,
  });
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
  harness.clock.advance(60_000);
  const refresh = await refreshToken(setup, instance);
  const fresh = await activationRequest(setup, await newInstance());
  const file = await signedFile({ tokens: [refresh.token, fresh.token], relayId: relay.id, key });
  const response = await upload(setup, file, app);
  expect(response.status).toBe(201);
  const { id } = response.json as { id: string };
  const result = await app.request(setup.owner, "GET", `/v1/airgap/batches/${id}/result`);
  expect(entriesOf(result.text).map((entry) => [entry.ok, entry.code])).toEqual([
    [true, undefined],
    [false, "feature_not_licensed"],
  ]);
});
