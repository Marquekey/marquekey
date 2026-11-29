import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign as signMessage } from "node:crypto";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { kmsKeys } from "@marquekey/db/enterprise/kms";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { plans } from "@marquekey/db/plans";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeKmsKey } from "@marquekey/db/testing/kms.factory";
import { issuerKeys } from "@marquekey/db/trust";
import { and, eq } from "drizzle-orm";
import { refreshActivationDocument } from "../../activations/activations.documents.ts";
import { refreshInstance } from "../../activations/activations.instance.ts";
import { activationFixtures, type Licensed } from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps, Tx } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import type { OutboundHttp } from "../../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { withActivation } from "../../licenses/testing/licenses.fixtures.ts";
import { withReseller } from "../../trust/testing/trust.resellers.ts";
import { activeSigner } from "../../trust/trust.sign.ts";
import { kmsCredentialsAad, verifiesWith } from "./kms.signer.ts";

const harness = useHarness("kms");
const fixtures = activationFixtures(harness);
const KEY_REF = "projects/p/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1";

let marquekeyIssuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(marquekeyIssuers.map((issuer) => issuer.close()));
  marquekeyIssuers = [];
  await harness.db.delete(instanceLicense);
});

interface FakeGcpKey {
  algorithm: string;
  pem: string;
  sign: (data: Buffer) => Buffer;
}

function ed25519Gcp(): FakeGcpKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    algorithm: "EC_SIGN_ED25519",
    pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    sign: (data) => signMessage(null, data, privateKey),
  };
}

function fakeGcp(fixed: FakeGcpKey | null, calls: string[]) {
  const keys = new Map<string, FakeGcpKey>();
  const keyOf = (url: string) => {
    const path = url.replace(/(\/publicKey|:asymmetricSign)$/, "");
    const key = fixed ?? keys.get(path) ?? ed25519Gcp();
    keys.set(path, key);
    return key;
  };
  const fetcher: OutboundHttp["fetch"] = async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "gcp-token" });
    }
    if (url.endsWith("/publicKey")) {
      const key = keyOf(url);
      return Response.json({ algorithm: key.algorithm, pem: key.pem });
    }
    if (url.endsWith(":asymmetricSign")) {
      const { data } = JSON.parse(String(init?.body)) as { data: string };
      return Response.json({ signature: keyOf(url).sign(Buffer.from(data, "base64")).toString("base64") });
    }
    return new Response("not found", { status: 404 });
  };
  return fetcher;
}

function gcpLab(key: FakeGcpKey, calls: string[] = []) {
  const deps: Deps = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch: fakeGcp(key, calls) } };
  return { deps, ...harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

function gcpCredentials() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    clientEmail: `signer-${randomBytes(4).toString("hex")}@p.iam.gserviceaccount.com`,
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function addGcpKey(lab: ReturnType<typeof gcpLab>, setup: Licensed, credentials = gcpCredentials()) {
  return lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: KEY_REF,
    purpose: "issuer",
    credentials,
  });
}

async function lockedApp() {
  const marquekey = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(marquekey);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [marquekey.publicKey] };
  return harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
}

async function sealedKey(setup: Licensed, purpose: "issuer" | "root" = "issuer") {
  const id = fixtureId(seededRandom(randomBytes(8).toString("hex")), "kms_");
  const { vendorId } = setup.scope;
  const credentialsEnc = await harness.sealForFixtures(
    harness.sql,
    vendorId,
    JSON.stringify({ address: "https://vault.invalid", token: "t" }),
    kmsCredentialsAad({ id, vendorId }),
  );
  return (await makeKmsKey(setup.ctx, { id, purpose, credentialsEnc })) as { id: string };
}

test("the GCP adapter proves the key with the service account and never returns its credentials", async () => {
  const calls: string[] = [];
  const key = ed25519Gcp();
  const lab = gcpLab(key, calls);
  const setup = await fixtures.licensed();
  const credentials = gcpCredentials();
  const added = await addGcpKey(lab, setup, credentials);
  expect([added.status, added.text]).toEqual([201, added.text]);
  expect(calls).toEqual([
    "https://oauth2.googleapis.com/token",
    `https://cloudkms.googleapis.com/v1/${KEY_REF}/publicKey`,
    `https://cloudkms.googleapis.com/v1/${KEY_REF}:asymmetricSign`,
  ]);
  expect(added.text).not.toContain("clientEmail");
  const listed = await lab.request(setup.owner, "GET", "/v1/kms-keys");
  expect(listed.text).not.toContain(credentials.clientEmail);
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.vendorId, setup.scope.vendorId));
  expect(row?.credentialsEnc).not.toContain(credentials.clientEmail);
  expect((added.json as { keyRef: string }).keyRef).toBe(KEY_REF);
});

test("a GCP key of another algorithm and a signature that does not verify are rejected", async () => {
  const setup = await fixtures.licensed();
  const key = ed25519Gcp();
  const other = await addGcpKey(gcpLab({ ...key, algorithm: "EC_SIGN_P256_SHA256" }), setup);
  expect([other.status, (other.json as { code: string }).code]).toEqual([422, "kms_key_not_ed25519"]);
  const liar = await addGcpKey(gcpLab({ ...key, sign: ed25519Gcp().sign }), setup);
  expect([liar.status, (liar.json as { code: string }).code]).toEqual([422, "kms_key_not_ed25519"]);
});

test("a reference of another shape and credentials of another provider answer 400", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const reference = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: "not-a-reference",
    purpose: "issuer",
    credentials: gcpCredentials(),
  });
  expect(reference.status).toBe(400);
  const credentials = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: KEY_REF,
    purpose: "issuer",
    credentials: { label: "t", pin: "1" },
  });
  expect(credentials.status).toBe(400);
});

test("AWS KMS is not offered", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const aws = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "aws_kms",
    keyRef: "alias/issuer",
    purpose: "issuer",
    credentials: {},
  });
  expect(aws.status).toBe(400);
});

test("the same key cannot be registered twice for a vendor", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  expect((await addGcpKey(lab, setup)).status).toBe(201);
  const again = await addGcpKey(lab, setup);
  expect([again.status, (again.json as { code: string }).code]).toEqual([409, "kms_key_in_use"]);
});

test("a key at work cannot be removed; once rotated away it retires and stops counting", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const { id } = (await addGcpKey(lab, setup)).json as { id: string };
  const rotate = () =>
    lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
      productId: setup.scope.productId,
    });
  const rotated = await rotate();
  expect([rotated.status, rotated.text]).toEqual([200, rotated.text]);
  const inUse = await lab.request(setup.owner, "DELETE", `/v1/kms-keys/${id}`);
  expect([inUse.status, (inUse.json as { code: string }).code]).toEqual([409, "kms_key_in_use"]);
  const twice = await rotate();
  expect([twice.status, (twice.json as { code: string }).code]).toEqual([409, "kms_key_in_use"]);
  const back = await lab.request(
    setup.owner,
    "POST",
    `/v1/products/${setup.scope.productId}/modes/test/issuers/rotate`,
  );
  expect([back.status, back.text]).toEqual([200, back.text]);
  const retired = await lab.request(setup.owner, "DELETE", `/v1/kms-keys/${id}`);
  expect([retired.status, (retired.json as { status: string }).status]).toEqual([200, "retired"]);
});

test("a key keeps signing after the license is gone, because instances depend on it", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const { id } = (await addGcpKey(lab, setup)).json as { id: string };
  const moved = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect([moved.status, moved.text]).toEqual([200, moved.text]);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(issuer);
  const locked: Deps = { ...lab.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const activation = await withActivation(harness, setup);
  const refreshed = await harness.db.transaction((tx: Tx) => refreshActivationDocument(locked, tx, activation, {}));
  expect(refreshed.changed).toBe(true);
});

test("with the KMS down, the refresh that enters the floating pool answers 200 without a bundle and takes no lease", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const { id } = (await addGcpKey(lab, setup)).json as { id: string };
  const moved = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect([moved.status, moved.text]).toEqual([200, moved.text]);
  const activation = await withActivation(harness, setup);
  await harness.db.update(plans).set({ licensingModel: "floating" }).where(eq(plans.id, setup.plan.id));
  const down = await withVendor(
    { ...lab.deps, outbound: { ...lab.deps.outbound, fetch: async () => new Response("down", { status: 503 }) } },
    setup.scope.vendorId,
  );
  const response = await refreshInstance(
    down,
    {
      ...setup.scope,
      instanceJkt: activation.instanceJkt,
      activationId: activation.id,
      licenseId: setup.license.id,
      epoch: activation.epoch,
      signedAt: harness.clock.now(),
      fingerprint: Buffer.alloc(32, 9).toString("base64url"),
    },
    { report: {}, ip: "198.51.100.7" },
  );
  expect(response).toMatchObject({ serverStatus: "active", changed: false });
  expect(response).not.toHaveProperty("bundle");
  expect(response).not.toHaveProperty("reason");
  expect(
    await harness.db.select().from(floatingLeases).where(eq(floatingLeases.licenseId, setup.license.id)),
  ).toHaveLength(0);
});

test("the issuer of a tenant reseller can live in the KMS and signs its licenses", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed();
  const { reseller } = await withReseller(harness, setup.scope);
  const added = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: KEY_REF,
    purpose: "issuer",
    credentials: gcpCredentials(),
  });
  const { id, publicKey } = added.json as { id: string; publicKey: string };
  const created = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/reseller-issuer`, {
    resellerId: reseller.id,
  });
  expect([created.status, created.text]).toEqual([200, created.text]);
  const { issuer } = created.json as { issuer: { kid: string; publicKey: string } };
  expect(issuer.publicKey).toBe(publicKey);
  const [row] = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
  expect([row?.privateKeyEnc, row?.kmsKeyId]).toEqual([null, id]);
  const signer = await harness.db.transaction((tx: Tx) => activeSigner(lab.deps, tx, setup.scope, reseller.id));
  expect(signer.kid).toBe(issuer.kid);
  const message = new TextEncoder().encode("signed by the reseller");
  expect(await verifiesWith(publicKey, message, await signer.key.sign(message))).toBe(true);
});

test("a key meant for another purpose is refused", async () => {
  const setup = await fixtures.licensed();
  const key = await sealedKey(setup, "root");
  const rotated = await harness.request(setup.owner, "POST", `/v1/kms-keys/${key.id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect([rotated.status, (rotated.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  const [issuer] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.status, "active")));
  expect(issuer?.kmsKeyId).toBeNull();
});

test("without the license adding keys and moving issuers answer 403, reading and testing stay open", async () => {
  const app = await lockedApp();
  const setup = await fixtures.licensed();
  const key = await sealedKey(setup);
  const add = await app.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "vault_transit",
    keyRef: "transit/k",
    purpose: "issuer",
    credentials: { address: "https://vault.invalid", token: "t" },
  });
  expect(add.status).toBe(403);
  const move = await app.request(setup.owner, "POST", `/v1/kms-keys/${key.id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect(move.status).toBe(403);
  expect((await app.request(setup.owner, "GET", "/v1/kms-keys")).status).toBe(200);
  const tested = await app.request(setup.owner, "POST", `/v1/kms-keys/${key.id}/test`);
  expect(tested.status).toBe(200);
  const removed = await app.request(setup.owner, "DELETE", `/v1/kms-keys/${key.id}`);
  expect(removed.status).toBe(200);
});

test("with KMS licensed but not rotation, a root on a key answers 403", async () => {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const operator: TestPrincipal = {
    vendorId: fixtureId(seededRandom("kms-rotation"), "ven_"),
    mode: "test",
    resellerId: null,
    isOperator: true,
  };
  const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
    licenseKey: "mk_lic_live_correct-horse-battery-staple",
  });
  const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
    features: ["trust.kms"],
  });
  expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  const setup = await fixtures.licensed();
  const key = await sealedKey(setup, "root");
  const added = await app.request(setup.owner, "POST", `/v1/kms-keys/${key.id}/root`, {
    productId: setup.scope.productId,
  });
  expect([added.status, (added.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
});

test("a failed test marks the key failing once and tells the owner", async () => {
  const setup = await fixtures.licensed();
  const key = await sealedKey(setup);
  for (const _ of [1, 2]) {
    const tested = await harness.request(setup.owner, "POST", `/v1/kms-keys/${key.id}/test`);
    expect([tested.status, (tested.json as { isWorking: boolean }).isWorking]).toEqual([200, false]);
  }
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.id, key.id));
  expect(row?.status).toBe("failing");
  const failures = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "kms_key.failed")));
  expect(failures).toHaveLength(1);
});

test("the limit of kms.keys: one more is 409, two at the last place leave one, retired keys do not count", async () => {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(issuer);
  const deps: Deps = {
    ...harness.deps,
    marquekeyPublicKeys: [issuer.publicKey],
    outbound: { ...harness.deps.outbound, fetch: fakeGcp(null, []) },
  };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const operator: TestPrincipal = {
    vendorId: fixtureId(seededRandom("kms-limit"), "ven_"),
    mode: "test",
    resellerId: null,
    isOperator: true,
  };
  const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
    licenseKey: "mk_lic_live_correct-horse-battery-staple",
  });
  const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
    features: ["trust.kms"],
    limits: { "kms.keys": 2 },
  });
  expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  const setup = await fixtures.licensed();
  const add = (version: number) =>
    app.request(setup.owner, "POST", "/v1/kms-keys", {
      provider: "gcp_kms",
      keyRef: KEY_REF.replace(/\d+$/, String(version)),
      purpose: "issuer",
      credentials: gcpCredentials(),
    });
  const first = await add(1);
  expect(first.status).toBe(201);
  const results = await Promise.all([add(2), add(3)]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expect(results.find((result) => result.status === 409)?.json).toMatchObject({ code: "marquekey_limit_reached" });
  const { id } = first.json as { id: string };
  expect((await app.request(setup.owner, "DELETE", `/v1/kms-keys/${id}`)).status).toBe(200);
  expect((await add(4)).status).toBe(201);
});

test("a 365 day offline document renews the certificate of a KMS issuer ahead", async () => {
  const lab = gcpLab(ed25519Gcp());
  const setup = await fixtures.licensed({ plan: { offlineDocumentSeconds: 365 * 86_400 } });
  const { id } = (await addGcpKey(lab, setup)).json as { id: string };
  const moved = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect([moved.status, moved.text]).toEqual([200, moved.text]);
  harness.clock.advance(265 * 86_400_000);
  const { newInstance } = await import("../../activations/testing/activations.fixtures.ts");
  const request = await fixtures.activationRequest(setup, await newInstance());
  const response = await lab.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request: request.token,
  });
  expect([response.status, response.text]).toEqual([201, response.text]);
  const { parseBundle, parseCompactJws } = await import("@marquekey/format/sign");
  const parts = parseBundle((response.json as { bundle: string }).bundle, "license+jwt");
  const leaf = parseCompactJws(parts.leaf, "license+jwt").payload as { iat: number; exp: number };
  expect(leaf.exp - leaf.iat).toBe(365 * 86_400);
});

test("at the kms.keys limit a new key answers 409 marquekey_limit_reached without calling the key service", async () => {
  const marquekey = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(marquekey);
  const calls: string[] = [];
  const deps: Deps = {
    ...harness.deps,
    marquekeyPublicKeys: [marquekey.publicKey],
    outbound: { ...harness.deps.outbound, fetch: fakeGcp(ed25519Gcp(), calls) },
  };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const setup = await fixtures.licensed();
  const operator: TestPrincipal = {
    vendorId: fixtureId(seededRandom("kms-operator"), "ven_"),
    mode: "test",
    resellerId: null,
    isOperator: true,
  };
  const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
    licenseKey: "mk_lic_live_correct-horse-battery-staple",
  });
  expect([offline.status, offline.text]).toEqual([200, offline.text]);
  const bundle = await marquekey.answer((offline.json as { request: string }).request, "file", {
    features: ["trust.kms"],
    limits: { "kms.keys": 1 },
  });
  expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  await sealedKey(setup);
  const added = await app.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: KEY_REF,
    purpose: "issuer",
    credentials: gcpCredentials(),
  });
  expect(added.status).toBe(409);
  expect(added.json).toMatchObject({ code: "marquekey_limit_reached", limitKey: "kms.keys", limit: 1, used: 1 });
  expect(calls).toEqual([]);
  expect(await harness.db.select().from(kmsKeys).where(eq(kmsKeys.vendorId, setup.scope.vendorId))).toHaveLength(1);
});
