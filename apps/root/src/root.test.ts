import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rootSignatures } from "@marquekey/db/root";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import {
  generateKeyPair,
  issuerRequestFor,
  keyThumbprintOf,
  newRootKey,
  readCertificate,
  readRevocationList,
  rootFileOf,
} from "@marquekey/root-signing";
import { largestRootFile } from "@marquekey/root-signing/testing";
import { sql } from "drizzle-orm";
import { OWNER, rootHarness } from "./infra/testing.ts";

const harness = rootHarness("root_app");
const random = seededRandom("root-app");
const TERMS = { days: 365, graceDays: 30, maxDocumentDays: 400 };
const WANT = {
  cap: ["license.issue" as const, "artifact.sign" as const],
  features: ["*"],
  limits: {},
  mdl: 400 * SECONDS.day,
  mac: 1_000_000_000,
};

type IssuerKey = Awaited<ReturnType<typeof generateKeyPair>>;

async function rootFile(mode: "test" | "live" = "live", subs: string[] = [], subKeys = new Map<string, string>()) {
  const root = await newRootKey(mode);
  const product = fixtureId(random, "prod_");
  const file = await rootFileOf({ vendor: fixtureId(random, "ven_"), product, root, revocation: null, subs, subKeys });
  return { root, product, file };
}

async function imported(subs: string[] = [], subKeys = new Map<string, string>()) {
  const owner = await harness.owner();
  const created = await rootFile("live", subs, subKeys);
  const response = await harness.request(owner, "POST", "/v1/root-keys", { file: created.file });
  expect(response.status).toBe(201);
  return { owner, ...created };
}

async function requestFor(product: string, sub: string, mode: "test" | "live" = "live", key?: IssuerKey) {
  return issuerRequestFor({
    key: key ?? (await generateKeyPair()),
    product,
    mode,
    sub,
    want: WANT,
    now: numericDate(harness.clock.now),
  });
}

test("the owner is set up once, signs in with the password and every write needs the same origin", async () => {
  const owner = await harness.owner();
  expect((await harness.request(null, "POST", "/v1/setup", OWNER)).json).toMatchObject({ code: "setup_completed" });
  const wrong = await harness.request({ jar: new Map() }, "POST", "/v1/sessions", {
    ...OWNER,
    password: "x".repeat(12),
  });
  expect(wrong.json).toMatchObject({ code: "credential_invalid" });
  const again = { jar: new Map<string, string>() };
  expect((await harness.request(again, "POST", "/v1/sessions", OWNER)).status).toBe(200);
  expect((await harness.request(again, "GET", "/v1/sessions/current")).json).toEqual({ email: OWNER.email });
  expect((await harness.request(null, "GET", "/v1/root-keys")).json).toMatchObject({ code: "unauthenticated" });
  const crossSite = await harness.request(
    owner,
    "POST",
    "/v1/root-keys",
    { file: {} },
    { origin: "https://evil.test" },
  );
  expect(crossSite.json).toMatchObject({ code: "forbidden" });
  const remote = await harness.request(owner, "GET", "http://root.example.com/v1/root-keys");
  expect(remote.json).toMatchObject({ code: "forbidden" });
});

test("a root backup imports once and an edited one is rejected with 422", async () => {
  const { owner, file, root } = await imported();
  const listed = (await harness.request<{ kid: string; mode: string }[]>(owner, "GET", "/v1/root-keys")).json;
  expect(listed.find((key) => key.kid === root.kid)).toMatchObject({ mode: "live" });
  expect((await harness.request(owner, "POST", "/v1/root-keys", { file })).json).toMatchObject({
    code: "root_exists",
  });
  const notABackup = await harness.request(owner, "POST", "/v1/root-keys", { file: {} });
  expect(notABackup.status).toBe(422);
  expect(notABackup.json).toMatchObject({ code: "invalid_root_file" });
  const edited = { ...file, subs: [fixtureId(random, "iss_")] };
  expect((await harness.request(owner, "POST", "/v1/root-keys", { file: edited })).json).toMatchObject({
    code: "invalid_root_file",
  });
});

test("a root backup whose kid is not the thumbprint of its public key, or whose public key is not the one of its seeds, is invalid_root_file", async () => {
  const owner = await harness.owner();
  const { file } = await rootFile();
  const other = await newRootKey("live");
  for (const edited of [
    { ...file, kid: other.kid },
    { ...file, publicKey: other.publicKey },
  ]) {
    const response = await harness.request(owner, "POST", "/v1/root-keys", { file: edited });
    expect(response.status).toBe(422);
    expect(response.json).toMatchObject({
      code: "invalid_root_file",
      detail: "the keys of the root backup do not match",
    });
  }
});

test("a root backup with the most subs and the largest revocation list imports", async () => {
  const owner = await harness.owner();
  const root = await newRootKey("live");
  const file = await largestRootFile({
    vendor: fixtureId(random, "ven_"),
    product: fixtureId(random, "prod_"),
    root,
    now: numericDate(harness.clock.now),
  });
  const response = await harness.request<{ kid: string; subs: string[]; revoked: string[] }>(
    owner,
    "POST",
    "/v1/root-keys",
    { file },
  );
  expect(response.status).toBe(201);
  expect(response.json.kid).toBe(root.kid);
  expect(response.json.subs).toHaveLength(file.subs.length);
});

test("the root app verifies the issuer request, assigns a fresh sub when the suggested one is taken and logs the signature", async () => {
  const taken = fixtureId(random, "iss_");
  const { owner, product, root } = await imported([taken]);
  const signed = await harness.request<{ certificate: string; sub: string }>(owner, "POST", "/v1/certificates", {
    rootKid: root.kid,
    clientId: null,
    request: await requestFor(product, taken),
    ...TERMS,
  });
  expect(signed.status).toBe(201);
  expect(signed.json.sub).not.toBe(taken);
  const claims = await readCertificate(signed.json.certificate, {
    product,
    publicKey: root.publicKey,
    now: numericDate(harness.clock.now),
  });
  expect(claims).toMatchObject({ sub: signed.json.sub, mod: "live", grace: 30 * SECONDS.day });
  const [logged] = await harness.deps.db.select().from(rootSignatures);
  expect(logged).toMatchObject({
    rootKid: root.kid,
    typ: "issuer+jwt",
    subject: signed.json.sub,
    tokenSha256: createHash("sha256").update(signed.json.certificate).digest("hex"),
  });
  const keys = (await harness.request<{ kid: string; subs: string[] }[]>(owner, "GET", "/v1/root-keys")).json;
  expect(keys.find((key) => key.kid === root.kid)?.subs).toContain(signed.json.sub);
  for (const request of [
    await requestFor(fixtureId(random, "prod_"), fixtureId(random, "iss_")),
    await requestFor(product, fixtureId(random, "iss_"), "test"),
  ]) {
    const rejected = await harness.request(owner, "POST", "/v1/certificates", {
      rootKid: root.kid,
      clientId: null,
      request,
      ...TERMS,
    });
    expect(rejected.json).toMatchObject({ code: "invalid_issuer_request" });
  }
});

test("renewing the same key keeps its sub, from the backup or from an earlier signature, and another key never gets it", async () => {
  const fromServer = fixtureId(random, "iss_");
  const serverKey = await generateKeyPair();
  const { owner, product, root } = await imported(
    [fromServer],
    new Map([[fromServer, await keyThumbprintOf(serverKey.jwk.pub)]]),
  );
  const sign = async (sub: string, key: IssuerKey) =>
    (
      await harness.request<{ sub: string }>(owner, "POST", "/v1/certificates", {
        rootKid: root.kid,
        clientId: null,
        request: await requestFor(product, sub, "live", key),
        ...TERMS,
      })
    ).json.sub;
  expect(await sign(fromServer, serverKey)).toBe(fromServer);
  expect(await sign(fromServer, await generateKeyPair())).not.toBe(fromServer);
  const fresh = fixtureId(random, "iss_");
  const freshKey = await generateKeyPair();
  expect(await sign(fresh, freshKey)).toBe(fresh);
  expect(await sign(fresh, freshKey)).toBe(fresh);
  expect(await sign(fresh, serverKey)).not.toBe(fresh);
  const revoked = await harness.request(owner, "POST", "/v1/revocations", { rootKid: root.kid, kids: [fresh] });
  expect(revoked.status).toBe(201);
  expect(await sign(fresh, freshKey)).not.toBe(fresh);
});

test("each revocation list keeps the earlier entries, only lists certified issuers and grows its seq", async () => {
  const first = fixtureId(random, "iss_");
  const second = fixtureId(random, "iss_");
  const { owner, product, root } = await imported([first, second]);
  const revoke = (kids: string[]) =>
    harness.request<{ revocation: string; seq: number; revoked: string[] }>(owner, "POST", "/v1/revocations", {
      rootKid: root.kid,
      kids,
    });
  const one = await revoke([first]);
  expect(one.status).toBe(201);
  const two = await revoke([second]);
  expect(two.json.revoked).toEqual([first, second].sort());
  expect(two.json.seq).toBeGreaterThan(one.json.seq);
  const list = await readRevocationList(two.json.revocation, { product, mode: "live", publicKey: root.publicKey });
  expect(list.revoked.map((entry) => entry.kid).sort()).toEqual([first, second].sort());
  expect((await revoke([fixtureId(random, "iss_")])).json).toMatchObject({ code: "invalid_request" });
});

test("a failed root import that is not a duplicate logs only the error class, code and constraint, never the private key", async () => {
  const owner = await harness.owner();
  const { file } = await rootFile();
  await harness.deps.db.execute(
    sql.raw("alter table root_keys add constraint root_keys_fails check (false) not valid"),
  );
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(JSON.stringify(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : arg))));
  };
  try {
    const response = await harness.request(owner, "POST", "/v1/root-keys", { file });
    expect(response.json).toMatchObject({ code: "internal_error" });
  } finally {
    console.error = original;
    await harness.deps.db.execute(sql.raw("alter table root_keys drop constraint root_keys_fails"));
  }
  expect(logged.join("\n")).toContain("root_keys_fails");
  expect(logged.join("\n")).not.toContain(file.privateKey);
  expect(logged.join("\n")).not.toContain("params:");
});
