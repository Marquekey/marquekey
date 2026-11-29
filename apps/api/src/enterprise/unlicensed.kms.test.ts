import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign as signMessage } from "node:crypto";
import { kmsKeys } from "@marquekey/db/enterprise/kms";
import { issuerKeys } from "@marquekey/db/trust";
import { and, count, eq } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import type { OutboundHttp } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { useHarness } from "../infra/testing.ts";
import { endCustomer, expectLimitReached, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_kms");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const KEY_REF = "projects/p/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1";

afterEach(lab.reset);

interface FakeGcpKey {
  algorithm: string;
  pem: string;
  sign: (data: Buffer) => Buffer;
}

function fakeGcp(): OutboundHttp["fetch"] {
  const keys = new Map<string, FakeGcpKey>();
  const keyOf = (url: string) => {
    const path = url.replace(/(\/publicKey|:asymmetricSign)$/, "");
    let key = keys.get(path);
    if (key === undefined) {
      const pair = generateKeyPairSync("ed25519");
      key = {
        algorithm: "EC_SIGN_ED25519",
        pem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
        sign: (data) => signMessage(null, data, pair.privateKey),
      };
      keys.set(path, key);
    }
    return key;
  };
  return async (input, init) => {
    const url = String(input);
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
}

function withFakeKms(): Partial<Deps> {
  return { outbound: { ...harness.deps.outbound, fetch: fakeGcp() } };
}

function credentials() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    clientEmail: `signer-${randomBytes(4).toString("hex")}@p.iam.gserviceaccount.com`,
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

const addKey = (app: { request: typeof harness.request }, setup: Licensed, version = 1) =>
  app.request(setup.owner, "POST", "/v1/kms-keys", {
    provider: "gcp_kms",
    keyRef: KEY_REF.replace(/\d+$/, String(version)),
    purpose: "issuer",
    credentials: credentials(),
  });

async function onKms() {
  const unlocked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.deps, ...withFakeKms() });
  const setup = await fixtures.licensed();
  const { id } = (await addKey(unlocked, setup)).json as { id: string };
  const moved = await unlocked.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expect(moved.status, moved.text).toBe(200);
  return { setup, id, unlocked };
}

const kmsRows = (vendorId: string) =>
  harness.db
    .select({ n: count() })
    .from(kmsKeys)
    .where(eq(kmsKeys.vendorId, vendorId))
    .then((rows) => rows[0]?.n ?? 0);

test("an issuer on a KMS key keeps signing the refresh of an end customer without trust.kms", async () => {
  const { setup, unlocked } = await onKms();
  const customer = endCustomer(harness, setup);
  await customer.activate(unlocked.request);
  const locked = await lab.lock(withFakeKms());
  const before = await kmsRows(setup.scope.vendorId);
  harness.clock.advance(2 * 86_400_000);
  const body = await customer.refresh(locked.app.request);
  expect(body.serverStatus).toBe("active");
  expect(await kmsRows(setup.scope.vendorId)).toBe(before);
});

test("adding KMS keys is closed without trust.kms", async () => {
  const setup = await fixtures.licensed();
  const locked = await lab.lock(withFakeKms());
  const before = await kmsRows(setup.scope.vendorId);
  expectNotLicensed(await addKey(locked.app, setup), "trust.kms");
  expect(await kmsRows(setup.scope.vendorId)).toBe(before);
});

test("moving an issuer to KMS is closed without trust.kms", async () => {
  const { setup, id } = await onKms();
  const [issuerBefore] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.status, "active")));
  const locked = await lab.lock(withFakeKms());
  const response = await locked.app.request(setup.owner, "POST", `/v1/kms-keys/${id}/rotate-issuer`, {
    productId: setup.scope.productId,
  });
  expectNotLicensed(response, "trust.kms");
  const [issuerAfter] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.status, "active")));
  expect(issuerAfter?.kid).toBe(issuerBefore?.kid ?? "");
});

test("moving an issuer from KMS to the KEK is allowed without trust.kms", async () => {
  const { setup } = await onKms();
  const locked = await lab.lock(withFakeKms());
  const before = await kmsRows(setup.scope.vendorId);
  const back = await locked.app.request(
    setup.owner,
    "POST",
    `/v1/products/${setup.scope.productId}/modes/test/issuers/rotate`,
  );
  expect(back.status, back.text).toBe(200);
  const [active] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.status, "active")));
  expect(active?.kmsKeyId).toBeNull();
  expect(await kmsRows(setup.scope.vendorId)).toBe(before);
});

test("the kms.keys limit: up to the limit, one more is 409, two concurrent at the last place leave one and a lower limit removes nothing", async () => {
  const locked = await lab.lock(withFakeKms());
  await lab.install(locked, { features: ["trust.kms"], limits: { "kms.keys": 2 } });
  const setup = await fixtures.licensed();
  expect((await addKey(locked.app, setup, 1)).status).toBe(201);
  const results = await Promise.all([addKey(locked.app, setup, 2), addKey(locked.app, setup, 3)]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expectLimitReached(results.find((result) => result.status === 409) ?? results[0]);
  expectLimitReached(await addKey(locked.app, setup, 4));
  const before = await kmsRows(setup.scope.vendorId);
  expect(before).toBe(2);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["trust.kms"], limits: { "kms.keys": 1 } });
  expect(await kmsRows(setup.scope.vendorId)).toBe(before);
  const listed = await locked.app.request(setup.owner, "GET", "/v1/kms-keys");
  expect((listed.json as { data: { status: string }[] }).data.every((key) => key.status !== "retired")).toBe(true);
  expectLimitReached(await addKey(locked.app, setup, 5));
});
