import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign as signMessage } from "node:crypto";
import { activations } from "@marquekey/db/activations";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { kmsKeys } from "@marquekey/db/enterprise/kms";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { notificationEvents } from "@marquekey/db/notifications";
import { planEntitlements, plans } from "@marquekey/db/plans";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeKmsKey } from "@marquekey/db/testing/kms.factory";
import { makeProductFeature, makeProductLimit } from "@marquekey/db/testing/products.factory";
import { issuerKeys } from "@marquekey/db/trust";
import { signComposite, verifyComposite } from "@marquekey/format/sign";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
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
import { KMS_MESSAGE_LIMITS } from "./kms.providers.ts";
import {
  KmsMessageTooLarge,
  KmsUnavailable,
  kmsCredentialsAad,
  kmsMessageLimitOfMode,
  kmsSigningKey,
  recordKmsFailure,
  recordKmsJobFailure,
} from "./kms.signer.ts";

const harness = useHarness("kms");
const fixtures = activationFixtures(harness);
const GCP_API = "https://cloudkms.googleapis.com/v1";
const MLDSA_REF = "projects/p/locations/global/keyRings/r/cryptoKeys/mldsa/cryptoKeyVersions/1";
const ED25519_REF = "projects/p/locations/global/keyRings/r/cryptoKeys/ed25519/cryptoKeyVersions/1";
const REFS = { mldsaKeyRef: MLDSA_REF, ed25519KeyRef: ED25519_REF };

let marquekeyIssuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(marquekeyIssuers.map((issuer) => issuer.close()));
  marquekeyIssuers = [];
  await harness.db.delete(instanceLicense);
});

interface FakeGcpKey {
  algorithm: string;
  publicKey: () => Record<string, unknown>;
  sign: (body: { data?: string; digest?: { externalMu?: string } }) => Buffer;
}

function ed25519Gcp(): FakeGcpKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    algorithm: "EC_SIGN_ED25519",
    publicKey: () => ({
      algorithm: "EC_SIGN_ED25519",
      pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    }),
    sign: ({ data }) => signMessage(null, Buffer.from(data ?? "", "base64"), privateKey),
  };
}

function mldsaGcp(): FakeGcpKey {
  const { publicKey, secretKey } = ml_dsa65.keygen(randomBytes(32));
  return {
    algorithm: "PQ_SIGN_ML_DSA_65",
    publicKey: () => ({
      algorithm: "PQ_SIGN_ML_DSA_65",
      publicKey: { data: Buffer.from(publicKey).toString("base64") },
      publicKeyFormat: "NIST_PQC",
    }),
    sign: ({ digest }) => {
      const mu = Buffer.from(digest?.externalMu ?? "", "base64");
      return Buffer.from(ml_dsa65.internal.sign(mu, secretKey, { externalMu: true }));
    },
  };
}

interface GcpPair {
  mldsa: FakeGcpKey;
  ed25519: FakeGcpKey;
}

function gcpPair(): GcpPair {
  return { mldsa: mldsaGcp(), ed25519: ed25519Gcp() };
}

interface GcpCall {
  method: string;
  url: string;
  body?: { data?: string; digest?: { externalMu?: string } };
}

function fakeGcp(fixed: GcpPair | null, calls: GcpCall[], failing?: (url: string) => boolean) {
  const keys = new Map<string, FakeGcpKey>();
  const keyOf = (path: string) => {
    const isMldsa = path.includes("/cryptoKeys/mldsa");
    const half = isMldsa ? "mldsa" : "ed25519";
    const key = fixed?.[half] ?? keys.get(path) ?? gcpPair()[half];
    keys.set(path, key);
    return key;
  };
  const fetcher: OutboundHttp["fetch"] = async (input, init) => {
    const url = String(input);
    const isSign = url.endsWith(":asymmetricSign");
    const body = isSign ? (JSON.parse(String(init?.body)) as GcpCall["body"]) : undefined;
    calls.push({ method: init?.method ?? "GET", url, ...(isSign ? { body } : {}) });
    if (failing?.(url)) {
      return new Response("down", { status: 503 });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "gcp-token" });
    }
    const path = url.replace(GCP_API, "").replace(/(\/publicKey(\?.*)?|:asymmetricSign)$/, "");
    const key = keyOf(path);
    if (url.endsWith(":asymmetricSign")) {
      return Response.json({ signature: key.sign(body ?? {}).toString("base64") });
    }
    if (url.includes("/publicKey")) {
      return Response.json(key.publicKey());
    }
    return Response.json({ name: path.slice(1), algorithm: key.algorithm });
  };
  return fetcher;
}

function gcpLab(pair: GcpPair, calls: GcpCall[] = [], failing?: (url: string) => boolean) {
  const deps: Deps = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch: fakeGcp(pair, calls, failing) } };
  return { deps, ...harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

function gcpCredentials() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    clientEmail: `signer-${randomBytes(4).toString("hex")}@p.iam.gserviceaccount.com`,
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function addGcpKey(
  lab: ReturnType<typeof gcpLab>,
  setup: Licensed,
  credentials = gcpCredentials(),
  refs: { mldsaKeyRef: string; ed25519KeyRef: string } = REFS,
) {
  return lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    ...refs,
    purpose: "issuer",
    credentials,
  });
}

async function gcpIssuer(lab: ReturnType<typeof gcpLab>, setup: Licensed) {
  const added = await addGcpKey(lab, setup);
  expect([added.status, added.text]).toEqual([201, added.text]);
  const { id } = added.json as { id: string };
  const moved = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect([moved.status, moved.text]).toEqual([200, moved.text]);
  return id;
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
    JSON.stringify({ label: "t", pin: "1" }),
    kmsCredentialsAad({ id, vendorId }),
  );
  return (await makeKmsKey(setup.ctx, { id, purpose, credentialsEnc })) as { id: string };
}

const signedWith = (calls: GcpCall[], ref: string) =>
  calls.filter((call) => call.url === `${GCP_API}/${ref}:asymmetricSign`).map((call) => call.body);

test("the GCP adapter registers two keys, proves both halves with the service account and never returns its credentials", async () => {
  const calls: GcpCall[] = [];
  const pair = gcpPair();
  const lab = gcpLab(pair, calls);
  const setup = await fixtures.licensed();
  const credentials = gcpCredentials();
  const added = await addGcpKey(lab, setup, credentials);
  expect([added.status, added.text]).toEqual([201, added.text]);
  expect(calls.map((call) => call.url).sort()).toEqual(
    [
      "https://oauth2.googleapis.com/token",
      `${GCP_API}/${MLDSA_REF}`,
      `${GCP_API}/${MLDSA_REF}/publicKey?publicKeyFormat=NIST_PQC`,
      `${GCP_API}/${MLDSA_REF}:asymmetricSign`,
      `${GCP_API}/${ED25519_REF}`,
      `${GCP_API}/${ED25519_REF}/publicKey`,
      `${GCP_API}/${ED25519_REF}:asymmetricSign`,
    ].sort(),
  );
  const [mldsaBody] = signedWith(calls, MLDSA_REF);
  expect(Object.keys(mldsaBody ?? {})).toEqual(["digest"]);
  expect(Buffer.from(mldsaBody?.digest?.externalMu ?? "", "base64")).toHaveLength(64);
  const [ed25519Body] = signedWith(calls, ED25519_REF);
  expect(Object.keys(ed25519Body ?? {})).toEqual(["data"]);
  expect(added.text).not.toContain("clientEmail");
  const listed = await lab.request(setup.owner, "GET", "/v1/kms-keys");
  expect(listed.text).not.toContain(credentials.clientEmail);
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.vendorId, setup.scope.vendorId));
  expect(row?.credentialsEnc).not.toContain(credentials.clientEmail);
  const view = added.json as { mldsaKeyRef: string; ed25519KeyRef: string; publicKey: string };
  expect([view.mldsaKeyRef, view.ed25519KeyRef]).toEqual([MLDSA_REF, ED25519_REF]);
  expect(view.publicKey).toHaveLength(2646);
  const ed25519Message = Buffer.from(ed25519Body?.data ?? "", "base64");
  expect(ed25519Message.subarray(0, 29).toString()).toBe("mldsa65-ed25519\nkey-proof:v1\n");
  expect(ed25519Message.subarray(29)).toHaveLength(32);
});

test("PQ 15: a KMS issuer signs composite licenses that verify, and the test proves the key with key-proof:v1", async () => {
  const calls: GcpCall[] = [];
  const lab = gcpLab(gcpPair(), calls);
  const setup = await fixtures.licensed();
  const id = await gcpIssuer(lab, setup);
  const signer = await harness.db.transaction((tx: Tx) => activeSigner(lab.deps, tx, setup.scope, null));
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.id, id));
  const message = new TextEncoder().encode("signed by two keys in the service");
  const signature = await signComposite(signer.key.signingKey, "jws:v1", message);
  await verifyComposite(row?.publicKey ?? "", "jws:v1", message, signature);
  calls.length = 0;
  const tested = await lab.request(setup.owner, "POST", `/v1/kms-keys/${id}/test`);
  expect([tested.status, (tested.json as { isWorking: boolean }).isWorking]).toEqual([200, true]);
  const [proofBody] = signedWith(calls, ED25519_REF);
  expect(
    Buffer.from(proofBody?.data ?? "", "base64")
      .subarray(0, 29)
      .toString(),
  ).toBe("mldsa65-ed25519\nkey-proof:v1\n");
});

test("PQ 15: with one valid reference the registration answers kms_key_wrong_algorithm naming the half that failed", async () => {
  const setup = await fixtures.licensed();
  const twoEd25519 = { mldsa: ed25519Gcp(), ed25519: ed25519Gcp() };
  const ed25519Twice = await addGcpKey(gcpLab(twoEd25519), setup);
  expect([ed25519Twice.status, (ed25519Twice.json as { code: string }).code]).toEqual([422, "kms_key_wrong_algorithm"]);
  const twoMldsa = { mldsa: mldsaGcp(), ed25519: mldsaGcp() };
  const mldsaTwice = await addGcpKey(gcpLab(twoMldsa), setup);
  expect([mldsaTwice.status, (mldsaTwice.json as { code: string }).code]).toEqual([422, "kms_key_wrong_algorithm"]);
  const pair = gcpPair();
  const other = await addGcpKey(
    gcpLab({ ...pair, ed25519: { ...pair.ed25519, algorithm: "EC_SIGN_P256_SHA256" } }),
    setup,
  );
  expect([other.status, (other.json as { code: string }).code]).toEqual([422, "kms_key_wrong_algorithm"]);
  const liar = await addGcpKey(gcpLab({ ...pair, mldsa: { ...pair.mldsa, sign: mldsaGcp().sign } }), setup);
  expect([liar.status, liar.json]).toMatchObject([422, { code: "kms_key_wrong_algorithm", setting: "mldsaKeyRef" }]);
  const ed25519Liar = await addGcpKey(
    gcpLab({ ...pair, ed25519: { ...pair.ed25519, sign: ed25519Gcp().sign } }),
    setup,
  );
  expect([ed25519Liar.status, ed25519Liar.json]).toMatchObject([
    422,
    { code: "kms_key_wrong_algorithm", setting: "ed25519KeyRef" },
  ]);
  const shortEd25519 = await addGcpKey(
    gcpLab({ ...pair, ed25519: { ...pair.ed25519, sign: (body) => pair.ed25519.sign(body).subarray(1) } }),
    setup,
  );
  expect([shortEd25519.status, shortEd25519.json]).toMatchObject([
    422,
    { code: "kms_key_wrong_algorithm", setting: "ed25519KeyRef" },
  ]);
  expect(await harness.db.select().from(kmsKeys).where(eq(kmsKeys.vendorId, setup.scope.vendorId))).toHaveLength(0);
});

test("PQ 15: when one half fails to sign, the key goes failing", async () => {
  const pair = gcpPair();
  const setup = await fixtures.licensed();
  const id = await gcpIssuer(gcpLab(pair), setup);
  const broken = gcpLab(pair, [], (url) => url === `${GCP_API}/${ED25519_REF}:asymmetricSign`);
  const signer = await kmsSigningKey(broken.deps, harness.db, setup.scope.vendorId, id);
  const failure = await signComposite(signer, "jws:v1", new Uint8Array(8)).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(KmsUnavailable);
  expect((failure as KmsUnavailable).code).toBe("kms_unavailable");
  await harness.db.transaction((tx: Tx) => recordKmsFailure(broken.deps, tx, (failure as KmsUnavailable).key));
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.id, id));
  expect(row?.status).toBe("failing");
});

test("PQ 15: a message over the KMS limit fails with kms_message_too_large, calls nothing, leaves the key active and notices from a job", async () => {
  const calls: GcpCall[] = [];
  const pair = gcpPair();
  const setup = await fixtures.licensed();
  const id = await gcpIssuer(gcpLab(pair), setup);
  const lab = gcpLab(pair, calls);
  const signer = await kmsSigningKey(lab.deps, harness.db, setup.scope.vendorId, id);
  const failure = await signComposite(signer, "jws:v1", new Uint8Array(65_536)).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(KmsMessageTooLarge);
  const tooLarge = failure as KmsMessageTooLarge;
  expect([tooLarge.code, tooLarge.failure]).toEqual(["kms_message_too_large", "kms_message_too_large"]);
  expect(calls).toEqual([]);
  await harness.db.transaction((tx: Tx) => recordKmsJobFailure(lab.deps, tx, tooLarge.key, tooLarge.failure));
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.id, id));
  expect(row?.status).toBe("active");
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, setup.scope.vendorId), eq(notificationEvents.type, "kms_key.failed")));
  expect(notices.map((notice) => (notice.data as { code: string }).code)).toEqual(["kms_message_too_large"]);
  const failures = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "kms_key.failed")));
  expect(failures).toHaveLength(0);
});

test("PQ 15: a document refresh over the KMS limit keeps the stored document, calls nothing, leaves the key active and sends no notice", async () => {
  const calls: GcpCall[] = [];
  const pair = gcpPair();
  const setup = await fixtures.licensed();
  const id = await gcpIssuer(gcpLab(pair), setup);
  const lab = gcpLab(pair, calls);
  const activation = await withActivation(harness, setup);
  const limit = KMS_MESSAGE_LIMITS.gcp_kms;
  KMS_MESSAGE_LIMITS.gcp_kms = 512;
  try {
    const refreshed = await harness.db.transaction((tx: Tx) => refreshActivationDocument(lab.deps, tx, activation, {}));
    expect(refreshed.changed).toBe(false);
  } finally {
    KMS_MESSAGE_LIMITS.gcp_kms = limit;
  }
  expect(calls.filter((call) => call.url.endsWith(":asymmetricSign"))).toEqual([]);
  const [row] = await harness.db.select().from(kmsKeys).where(eq(kmsKeys.id, id));
  expect(row?.status).toBe("active");
  const [stored] = await harness.db.select().from(activations).where(eq(activations.id, activation.id));
  expect(stored?.bundle).toBe(activation.bundle);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, setup.scope.vendorId), eq(notificationEvents.type, "kms_key.failed")));
  expect(notices).toEqual([]);
});

test("PQ 15: a plan edit that would not fit the KMS limit answers document_too_large with reason kms", async () => {
  const setup = await fixtures.licensed();
  const key = (prefix: string, index: number) => `${prefix}${index}`.padEnd(128, "x");
  const terms = {
    vendorId: setup.scope.vendorId,
    productId: setup.scope.productId,
    mode: setup.scope.mode,
    planId: setup.plan.id,
  };
  for (let index = 0; index < 250; index += 1) {
    await makeProductFeature(setup.ctx, { key: key("f", index), sellable: false });
  }
  await makeProductLimit(setup.ctx, { key: "seats" });
  for (let index = 0; index < 62; index += 1) {
    await makeProductLimit(setup.ctx, { key: key("l", index) });
  }
  await harness.db.insert(planEntitlements).values([
    ...Array.from({ length: 250 }, (_, index) => ({ ...terms, kind: "feature" as const, key: key("f", index) })),
    ...Array.from({ length: 62 }, (_, index) => ({
      ...terms,
      kind: "limit" as const,
      key: key("l", index),
      value: 1,
    })),
  ]);
  const metadata = { terms: "p".repeat(3_980) };
  const before = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, { metadata });
  expect([before.status, before.text]).toEqual([200, before.text]);
  await harness.db.update(plans).set({ metadata: null }).where(eq(plans.id, setup.plan.id));
  await gcpIssuer(gcpLab(gcpPair()), setup);
  const patched = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, { metadata });
  expect(patched.status).toBe(422);
  expect(patched.json).toMatchObject({
    code: "document_too_large",
    reason: "kms",
    nextStep: "Reduce the document or move the key out of the key management service",
  });
  const small = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, {
    metadata: { terms: "short" },
  });
  expect([small.status, small.text]).toEqual([200, small.text]);
});

test("a reference of another shape and credentials of another provider answer 400", async () => {
  const lab = gcpLab(gcpPair());
  const setup = await fixtures.licensed();
  const reference = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    mldsaKeyRef: MLDSA_REF,
    ed25519KeyRef: "not-a-reference",
    purpose: "issuer",
    credentials: gcpCredentials(),
  });
  expect([reference.status, (reference.json as { setting?: string }).setting]).toEqual([400, "ed25519KeyRef"]);
  const credentials = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    ...REFS,
    purpose: "issuer",
    credentials: { label: "t", pin: "1" },
  });
  expect(credentials.status).toBe(400);
});

test("AWS KMS and Vault Transit are not offered", async () => {
  const lab = gcpLab(gcpPair());
  const setup = await fixtures.licensed();
  for (const provider of ["aws_kms", "vault_transit"]) {
    const refused = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
      provider,
      mldsaKeyRef: "issuer-mldsa",
      ed25519KeyRef: "issuer-ed25519",
      purpose: "issuer",
      credentials: {},
    });
    expect(refused.status).toBe(400);
  }
});

test("the same key cannot be registered twice for a vendor", async () => {
  const lab = gcpLab(gcpPair());
  const setup = await fixtures.licensed();
  expect((await addGcpKey(lab, setup)).status).toBe(201);
  const again = await addGcpKey(lab, setup);
  expect([again.status, (again.json as { code: string }).code]).toEqual([409, "kms_key_in_use"]);
});

test("a key at work cannot be removed; once rotated away it retires and stops counting", async () => {
  const lab = gcpLab(gcpPair());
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
  const lab = gcpLab(gcpPair());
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
  const lab = gcpLab(gcpPair());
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

test("the issuer of a tenant reseller can live in the KMS, signs its licenses and its limit counts for the documents of the mode", async () => {
  const lab = gcpLab(gcpPair());
  const setup = await fixtures.licensed();
  const { reseller } = await withReseller(harness, setup.scope);
  const limitOfMode = () => harness.db.transaction((tx: Tx) => kmsMessageLimitOfMode(tx, setup.scope));
  expect(await limitOfMode()).toBeNull();
  const added = await lab.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    ...REFS,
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
  expect(row?.status).toBe("active");
  expect(await limitOfMode()).toBe(KMS_MESSAGE_LIMITS.gcp_kms);
  const signer = await harness.db.transaction((tx: Tx) => activeSigner(lab.deps, tx, setup.scope, reseller.id));
  expect(signer.kid).toBe(issuer.kid);
  const message = new TextEncoder().encode("signed by the reseller");
  const signature = await signComposite(signer.key.signingKey, "jws:v1", message);
  await verifyComposite(publicKey, "jws:v1", message, signature);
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
    provider: "pkcs11",
    mldsaKeyRef: "issuer-mldsa",
    ed25519KeyRef: "issuer-ed25519",
    purpose: "issuer",
    credentials: { label: "t", pin: "1" },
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
      mldsaKeyRef: MLDSA_REF.replace(/\d+$/, String(version)),
      ed25519KeyRef: ED25519_REF.replace(/\d+$/, String(version)),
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
  const lab = gcpLab(gcpPair());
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
  const calls: GcpCall[] = [];
  const deps: Deps = {
    ...harness.deps,
    marquekeyPublicKeys: [marquekey.publicKey],
    outbound: { ...harness.deps.outbound, fetch: fakeGcp(gcpPair(), calls) },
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
    ...REFS,
    purpose: "issuer",
    credentials: gcpCredentials(),
  });
  expect(added.status).toBe(409);
  expect(added.json).toMatchObject({ code: "marquekey_limit_reached", limitKey: "kms.keys", limit: 1, used: 1 });
  expect(calls).toEqual([]);
  expect(await harness.db.select().from(kmsKeys).where(eq(kmsKeys.vendorId, setup.scope.vendorId))).toHaveLength(1);
});
