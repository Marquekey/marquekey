import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { type CompositeJwk, formatBundle, signLicense, thumbprint } from "@marquekey/format/sign";
import { verifyBrandBundle, verifyBundle, verifyRevocationList } from "@marquekey/format/verify";
import {
  assertBrandEncodes,
  brandBundleOf,
  brandIssuerOf,
  type CertificatePolicy,
  decodeRootPublicKey,
  distributionPolicy,
  emissionBundleOf,
  emissionEnvelopeOf,
  generateKeyPair,
  issuerPolicy,
  issuerRequestFor,
  keyThumbprintOf,
  newRootKey,
  ROOT_FILE_MAX_BYTES,
  ROOT_FILE_MAX_SUBS,
  type RootSigner,
  readBrandDocument,
  readCertificate,
  readDistributionCertificate,
  readEmissionReport,
  readRevocationList,
  readRootFile,
  reissueIssuerCertificate,
  rootFileOf,
  rootKidOf,
  rootSignerOf,
  signBrandDocument,
  signEmissionReport,
  signIssuerCertificate,
  signRevocationList,
} from "./index.ts";
import { largestRootFile } from "./testing.ts";

const NOW = 1_792_310_400;
const PRODUCT = "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const OTHER_PRODUCT = "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8RA";
const SUB_A = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M";
const SUB_B = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N";
const DAY_SECONDS = 86_400;
const VENDOR = "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const OTHER_VENDOR = "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8RA";
const GO_MODULE = join(import.meta.dirname, "../../sdk-go/format");

const POLICY: CertificatePolicy = {
  cap: ["license.issue", "artifact.sign"],
  features: ["*"],
  limits: {},
  mdl: 400 * DAY_SECONDS,
  mac: 1_000_000_000,
};

const WANT = { cap: POLICY.cap, features: ["*"], limits: {}, mdl: POLICY.mdl, mac: POLICY.mac };

async function rootOf(mode: "test" | "live" = "test"): Promise<RootSigner> {
  return rootSignerOf(await newRootKey(mode));
}

interface IssuerOptions {
  sub?: string;
  key?: Awaited<ReturnType<typeof generateKeyPair>>;
  certified?: ReadonlyMap<string, string | null>;
  revoked?: string[];
  forceSub?: boolean;
}

async function issuerFor(root: RootSigner, options: IssuerOptions = {}) {
  const key = options.key ?? (await generateKeyPair());
  const request = await issuerRequestFor({
    key,
    product: PRODUCT,
    mode: root.mode,
    ...(options.sub === undefined ? {} : { sub: options.sub }),
    want: WANT,
    now: NOW,
  });
  const certificate = await signIssuerCertificate(root, {
    product: PRODUCT,
    request,
    policy: POLICY,
    now: NOW,
    lifetimeSeconds: 365 * DAY_SECONDS,
    graceSeconds: 30 * DAY_SECONDS,
    ...(options.certified === undefined ? {} : { certified: options.certified }),
    ...(options.revoked === undefined ? {} : { revoked: new Set(options.revoked) }),
    newSub: () => SUB_B,
    ...(options.forceSub === undefined ? {} : { forceSub: options.forceSub }),
  });
  return { key, request, certificate };
}

async function licenseBundle(root: RootSigner, revocation?: string) {
  const { key, certificate } = await issuerFor(root, { sub: SUB_A });
  const instance = await generateKeyPair();
  const jkt = await thumbprint(new Uint8Array(Buffer.from(instance.jwk.pub, "base64url")));
  const leaf = await signLicense(
    {
      iss: certificate.claims.sub,
      aud: PRODUCT,
      sub: "lic_01JB7R1N8C",
      jti: "doc_01JB7S3T5V",
      mod: root.mode,
      cnf: { jkt },
      iat: NOW,
      nbf: NOW - 300,
      exp: NOW + 30 * DAY_SECONDS,
      grace: 14 * DAY_SECONDS,
      plan: "plan_01JB7P9Z3D",
      cus: "cus_01JB7R0F1Q",
      features: ["reports"],
      limits: { seats: 5 },
      src: "https://licenses.example.com",
    },
    key.signingKey,
  );
  return {
    jkt,
    bundle: formatBundle({
      leafTyp: "license+jwt",
      certificate: certificate.token,
      leaf,
      ...(revocation === undefined ? {} : { revocation }),
    }),
  };
}

describe("root keys", () => {
  test("a root key file is signed by its root, which seals its vendor, product and mode", async () => {
    const a = await newRootKey("live");
    const b = await newRootKey("live");
    const issuer = await generateKeyPair();
    const issuerKid = await keyThumbprintOf(issuer.jwk.pub);
    const subKeys = new Map([
      [SUB_A, issuerKid],
      [SUB_B, issuerKid],
    ]);
    const file = await rootFileOf({
      vendor: VENDOR,
      product: PRODUCT,
      root: a,
      revocation: null,
      subs: [SUB_A],
      subKeys,
    });
    const read = await readRootFile(file);
    expect(read.signer.kid).toBe(a.kid);
    expect(read.file.subKeys).toEqual({ [SUB_A]: issuerKid });
    expect({ vendor: read.file.vendor, product: read.file.product, mode: read.file.mode }).toEqual({
      vendor: VENDOR,
      product: PRODUCT,
      mode: "live",
    });
    const edits = [
      { ...file, vendor: OTHER_VENDOR },
      { ...file, product: OTHER_PRODUCT },
      { ...file, subs: [] },
      { ...file, subKeys: {} },
      { ...file, subKeys: { [SUB_A]: issuerKid, [SUB_B]: issuerKid } },
      { ...file, mode: "test" },
      { ...file, mode: "test", publicKey: a.publicKey.replace("mk_pub_live_", "mk_pub_test_") },
    ];
    for (const edited of edits) {
      await expect(readRootFile(edited)).rejects.toMatchObject({ problem: expect.stringMatching(/edited|keys/) });
    }
    await expect(readRootFile({ ...file, publicKey: b.publicKey, kid: b.kid })).rejects.toMatchObject({
      problem: expect.stringMatching(/keys|edited/),
    });
    await expect(readRootFile({ ...file, extra: 1 })).rejects.toMatchObject({ problem: "shape" });
    await expect(readRootFile({ ...file, subKeys: { [SUB_A]: issuer.jwk.pub } })).rejects.toMatchObject({
      problem: "shape",
    });
  });

  test("a root file whose public key is not the one of its seeds, or whose kid is not its thumbprint, is invalid_root_file with problem keys", async () => {
    const a = await newRootKey("live");
    const b = await newRootKey("live");
    const file = await rootFileOf({
      vendor: VENDOR,
      product: PRODUCT,
      root: a,
      revocation: null,
      subs: [],
      subKeys: new Map(),
    });
    await expect(readRootFile({ ...file, publicKey: b.publicKey })).rejects.toMatchObject({
      code: "invalid_root_file",
      problem: "keys",
    });
    await expect(readRootFile({ ...file, kid: b.kid })).rejects.toMatchObject({
      code: "invalid_root_file",
      problem: "keys",
    });
    await expect(readRootFile({ ...file, privateKey: b.privateKey })).rejects.toMatchObject({
      code: "invalid_root_file",
      problem: "keys",
    });
  });

  test("a root file with the most subs and the largest revocation list stays under ROOT_FILE_MAX_BYTES", async () => {
    const file = await largestRootFile({
      vendor: `abcde_${"V".repeat(64)}`,
      product: `abcde_${"P".repeat(64)}`,
      root: await newRootKey("live"),
      now: NOW,
    });
    const bytes = new TextEncoder().encode(JSON.stringify(file)).length;
    expect(bytes).toBeLessThanOrEqual(ROOT_FILE_MAX_BYTES);
    expect(ROOT_FILE_MAX_BYTES - bytes).toBeLessThan(FORMAT_LIMITS.jwsBytes);
    expect((await readRootFile(JSON.parse(JSON.stringify(file)))).file.subs).toHaveLength(ROOT_FILE_MAX_SUBS);
  });

  test("the key id of a root is the RFC 7638 thumbprint of its public key and the prefix carries its mode", async () => {
    const root = await newRootKey("test");
    const { mode, jwk } = decodeRootPublicKey(root.publicKey);
    expect(mode).toBe("test");
    expect(root.publicKey).toMatch(/^mk_pub_test_[A-Za-z0-9_-]{2646}$/);
    expect(root.kid).toBe(await thumbprint(new Uint8Array(Buffer.from(jwk.pub, "base64url"))));
    expect(await rootKidOf(root.publicKey)).toBe(root.kid);
  });
});

describe("issuer certificates", () => {
  test("a certificate from an issuer request verifies in a bundle with @marquekey/format/verify", async () => {
    const root = await rootOf("live");
    const { bundle, jkt } = await licenseBundle(root);
    const verified = await verifyBundle(bundle, { product: PRODUCT, roots: [root.publicKey], instance: jkt, now: NOW });
    expect(verified.state).toEqual({ result: "valid" });
    expect(verified.features).toEqual(["reports"]);
  });

  test("the certificate carries the policy of the root, the backdated nbf and the requested key", async () => {
    const root = await rootOf();
    const { key, certificate } = await issuerFor(root, { sub: SUB_A });
    expect(certificate.claims).toMatchObject({
      iss: root.kid,
      sub: SUB_A,
      aud: PRODUCT,
      mod: "test",
      cnf: { jwk: key.jwk },
      nbf: NOW - DAY_SECONDS,
      exp: NOW + 365 * DAY_SECONDS,
      grace: 30 * DAY_SECONDS,
      cap: ["license.issue", "artifact.sign"],
      features: ["*"],
      mdl: 400 * DAY_SECONDS,
    });
  });

  test("the root assigns the sub: a taken suggestion gets a new one, and a forced one is issuer_sub_taken", async () => {
    const root = await rootOf();
    const taken = new Map([[SUB_A, null]]);
    expect((await issuerFor(root, { sub: SUB_A, certified: taken })).certificate.claims.sub).toBe(SUB_B);
    await expect(issuerFor(root, { sub: SUB_A, certified: taken, forceSub: true })).rejects.toMatchObject({
      code: "issuer_sub_taken",
    });
    expect((await issuerFor(root, { sub: SUB_A, revoked: [SUB_A] })).certificate.claims.sub).toBe(SUB_B);
  });

  test("the same key keeps its sub on renewal, another key or a revoked sub never gets it", async () => {
    const root = await rootOf();
    const key = await generateKeyPair();
    const other = await generateKeyPair();
    const certified = new Map([[SUB_A, await keyThumbprintOf(key.jwk.pub)]]);
    const renewed = await issuerFor(root, { sub: SUB_A, key, certified });
    expect(renewed.certificate.claims).toMatchObject({ sub: SUB_A, cnf: { jwk: { pub: key.jwk.pub } } });
    expect((await issuerFor(root, { sub: SUB_A, key, certified, forceSub: true })).certificate.claims.sub).toBe(SUB_A);
    expect((await issuerFor(root, { sub: SUB_A, key: other, certified })).certificate.claims.sub).toBe(SUB_B);
    await expect(issuerFor(root, { sub: SUB_A, key: other, certified, forceSub: true })).rejects.toMatchObject({
      code: "issuer_sub_taken",
    });
    expect((await issuerFor(root, { sub: SUB_A, key, certified, revoked: [SUB_A] })).certificate.claims.sub).toBe(
      SUB_B,
    );
  });

  test("issuerPolicy is the one ceiling of the server and the root app", () => {
    expect(issuerPolicy(400)).toEqual(POLICY);
  });

  test("a request for another product, another mode or signed by another key is rejected", async () => {
    const root = await rootOf("live");
    const key = await generateKeyPair();
    const other = await generateKeyPair();
    const sign = (request: string) =>
      signIssuerCertificate(root, {
        product: PRODUCT,
        request,
        policy: POLICY,
        now: NOW,
        lifetimeSeconds: DAY_SECONDS,
        graceSeconds: 0,
        newSub: () => SUB_A,
      });
    const forOther = await issuerRequestFor({ key, product: OTHER_PRODUCT, mode: "live", want: WANT, now: NOW });
    const forTest = await issuerRequestFor({ key, product: PRODUCT, mode: "test", want: WANT, now: NOW });
    const stolen = await issuerRequestFor({
      key: { jwk: key.jwk, signingKey: other.signingKey },
      product: PRODUCT,
      mode: "live",
      want: WANT,
      now: NOW,
    }).catch(() => null);
    await expect(sign(forOther)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(sign(forTest)).rejects.toMatchObject({ code: "invalid_request" });
    expect(stolen).toBeNull();
  });

  test("the strict reader accepts a certificate of this root and refuses another root, product or mode", async () => {
    const root = await rootOf("live");
    const other = await rootOf("live");
    const { certificate } = await issuerFor(root, { sub: SUB_A });
    const expected = { product: PRODUCT, publicKey: root.publicKey, now: NOW };
    expect(await readCertificate(certificate.token, expected)).toEqual(certificate.claims);
    for (const wrong of [
      { ...expected, publicKey: other.publicKey },
      { ...expected, product: OTHER_PRODUCT },
      { ...expected, publicKey: (await rootOf("test")).publicKey },
    ]) {
      await expect(readCertificate(certificate.token, wrong)).rejects.toMatchObject({ code: "invalid_request" });
    }
    await expect(readCertificate("not-a-token", expected)).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("a narrower policy caps what the request wants", async () => {
    const root = await rootOf();
    const key = await generateKeyPair();
    const request = await issuerRequestFor({
      key,
      product: PRODUCT,
      mode: "test",
      want: { cap: ["license.issue"], features: ["*"], limits: { seats: 900 }, mdl: 999 * DAY_SECONDS, mac: 50 },
      now: NOW,
    });
    const { claims } = await signIssuerCertificate(root, {
      product: PRODUCT,
      request,
      policy: { ...POLICY, features: ["reports"], limits: { seats: 100, servers: 2 } },
      now: NOW,
      lifetimeSeconds: DAY_SECONDS,
      graceSeconds: 0,
      newSub: () => SUB_A,
    });
    expect(claims).toMatchObject({
      cap: ["license.issue"],
      features: ["reports"],
      limits: { seats: 100, servers: 2 },
      mdl: 400 * DAY_SECONDS,
      mac: 50,
    });
  });
});

describe("reissued certificates", () => {
  test("a reissue certifies a known key again, without a request, with the ceiling it is given", async () => {
    const root = await rootOf();
    const issuer = await generateKeyPair();
    const policy: CertificatePolicy = { ...POLICY, cap: ["license.issue", "report.sign"], features: ["reports"] };
    const { token, claims } = await reissueIssuerCertificate(root, {
      product: PRODUCT,
      sub: SUB_A,
      jwk: issuer.jwk,
      policy,
      now: NOW,
      lifetimeSeconds: 30 * DAY_SECONDS,
      graceSeconds: DAY_SECONDS,
    });
    expect(claims).toMatchObject({ sub: SUB_A, cap: policy.cap, features: ["reports"], grace: DAY_SECONDS });
    expect(claims.cnf.jwk).toEqual(issuer.jwk);
    expect(await readCertificate(token, { product: PRODUCT, publicKey: root.publicKey, now: NOW })).toEqual(claims);
  });

  test("a reissue keeps the name of the certificate it replaces", async () => {
    const root = await rootOf();
    const issuer = await generateKeyPair();
    const { claims } = await reissueIssuerCertificate(root, {
      product: PRODUCT,
      sub: SUB_A,
      jwk: issuer.jwk,
      policy: POLICY,
      now: NOW,
      lifetimeSeconds: 30 * DAY_SECONDS,
      graceSeconds: DAY_SECONDS,
      name: "Acme production",
    });
    expect(claims.name).toBe("Acme production");
  });
});

describe("revocation lists", () => {
  test("seq follows the clock and never goes back, and the list verifies with @marquekey/format/verify", async () => {
    const root = await rootOf("live");
    const first = await signRevocationList(root, {
      product: PRODUCT,
      previousSeq: null,
      revoked: [{ kid: SUB_A, at: NOW }],
      now: NOW,
    });
    expect(first.seq).toBe(NOW);
    const ahead = await signRevocationList(root, {
      product: PRODUCT,
      previousSeq: NOW + 500,
      revoked: [{ kid: SUB_A, at: NOW }],
      now: NOW,
    });
    expect(ahead.seq).toBe(NOW + 501);
    const verified = await verifyRevocationList(ahead.token, {
      product: PRODUCT,
      roots: [root.publicKey],
      mod: "live",
    });
    expect(verified.revoked).toEqual([SUB_A]);
    expect(
      await readRevocationList(ahead.token, { product: PRODUCT, mode: "live", publicKey: root.publicKey }),
    ).toEqual({ seq: NOW + 501, iat: NOW, revoked: [{ kid: SUB_A, at: NOW }] });
  });

  test("a list of another root or another product is rejected by the strict reader", async () => {
    const root = await rootOf("live");
    const other = await rootOf("live");
    const list = await signRevocationList(other, { product: PRODUCT, previousSeq: null, revoked: [], now: NOW });
    await expect(
      readRevocationList(list.token, { product: PRODUCT, mode: "live", publicKey: root.publicKey }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const own = await signRevocationList(root, { product: PRODUCT, previousSeq: null, revoked: [], now: NOW });
    await expect(
      readRevocationList(own.token, { product: OTHER_PRODUCT, mode: "live", publicKey: root.publicKey }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("a revoked issuer leaves its license expired in the bundle", async () => {
    const root = await rootOf("live");
    const list = await signRevocationList(root, {
      product: PRODUCT,
      previousSeq: null,
      revoked: [{ kid: SUB_A, at: NOW }],
      now: NOW,
    });
    const { bundle, jkt } = await licenseBundle(root, list.token);
    const verified = await verifyBundle(bundle, { product: PRODUCT, roots: [root.publicKey], instance: jkt, now: NOW });
    expect(verified).toMatchObject({ state: { result: "expired", reason: "issuer_revoked" }, features: [] });
  });
});

describe("the Go verifier", () => {
  let directory = "";
  let binary = "";

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "root-signing-go-"));
    binary = join(directory, "format-verify");
    const build = spawnSync("go", ["build", "-o", binary, "./cmd/format-verify"], { cwd: GO_MODULE, encoding: "utf8" });
    if (build.status !== 0) {
      throw new Error(`go build failed: ${build.stderr}`);
    }
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function goVerify(vectors: object[]): Record<string, unknown>[] {
    const run = spawnSync(binary, [], {
      input: `${vectors.map((v) => JSON.stringify(v)).join("\n")}\n`,
      encoding: "utf8",
    });
    return run.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  test("verifies the bundle, the revocation list and the issuer request signed here", async () => {
    const root = await rootOf("live");
    const list = await signRevocationList(root, {
      product: PRODUCT,
      previousSeq: null,
      revoked: [{ kid: SUB_B, at: NOW }],
      now: NOW,
    });
    const { bundle, jkt } = await licenseBundle(root, list.token);
    const { request } = await issuerFor(root, { sub: SUB_A });
    const state = { maxIat: 0, revocations: {}, maxIatBySub: {}, maxPubByChannelName: {}, recentReqs: [] };
    const [bundleOutcome, revocationOutcome, requestOutcome] = goVerify([
      {
        id: "bundle",
        kind: "bundle",
        input: {
          bundle,
          product: PRODUCT,
          roots: [root.publicKey],
          instance: jkt,
          now: NOW,
          state,
          leafTyp: "license+jwt",
          revokedIssuers: [],
        },
      },
      {
        id: "revocation",
        kind: "revocation",
        input: { token: list.token, roots: [root.publicKey], product: PRODUCT, mod: "live" },
      },
      {
        id: "request",
        kind: "request",
        input: {
          token: request,
          typ: "issuer-request+jwt",
          channel: "network",
          product: PRODUCT,
          mod: "live",
          now: NOW,
        },
      },
    ]);
    expect(bundleOutcome).toMatchObject({ id: "bundle", result: "valid", features: ["reports"] });
    expect(revocationOutcome).toMatchObject({ id: "revocation", result: "ok", revoked: [SUB_B] });
    expect(requestOutcome).toEqual({ id: "request", result: "ok" });
  });
});

describe("brand documents", () => {
  const KID = "dis_01JB7Q2M4X8Z3D5F6G7H8J9K0M";
  const ASSET = { kind: "logo_light", path: "logo_light.svg", sha256: "a".repeat(64) };
  const CONTENT = {
    sub: "dbr_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
    ver: 2,
    brand: { productName: "Acme Cloud" },
    assets: [ASSET],
  };

  async function distributionIssuer(lifetimeSeconds = 30 * DAY_SECONDS) {
    const root = await rootOf();
    const key = await generateKeyPair();
    const policy = distributionPolicy(lifetimeSeconds);
    const request = await issuerRequestFor({ key, product: PRODUCT, mode: "test", sub: KID, want: policy, now: NOW });
    const certificate = await signIssuerCertificate(root, {
      product: PRODUCT,
      request,
      policy,
      now: NOW,
      lifetimeSeconds,
      graceSeconds: 0,
      newSub: () => KID,
    });
    const sign = key.signingKey;
    return { root, key, sign, certificate };
  }

  const inputOf = (exp: number, verifyWith: CompositeJwk) => ({
    ...CONTENT,
    kid: KID,
    product: PRODUCT,
    mode: "test" as const,
    now: NOW,
    exp,
    verifyWith,
  });

  test("a new issuer has a certificate signed only with brand.sign", async () => {
    const { root, certificate } = await distributionIssuer();
    const claims = await readDistributionCertificate(certificate.token, {
      product: PRODUCT,
      publicKey: root.publicKey,
    });
    expect(claims).toMatchObject({ sub: KID, cap: ["brand.sign"], features: [], limits: {}, mac: 1 });
    await expect(
      readCertificate(certificate.token, { product: PRODUCT, publicKey: root.publicKey, now: NOW }),
    ).rejects.toThrow();
  });

  test("signBrandDocument builds a brand bundle that verifies with its assets", async () => {
    const { key, sign, certificate } = await distributionIssuer();
    const signed = await signBrandDocument(sign, inputOf(certificate.claims.exp, key.jwk));
    expect(signed.claims.exp).toBe(certificate.claims.exp);
    const read = await readBrandDocument(signed.token, key);
    expect(read).toMatchObject({ iss: KID, aud: PRODUCT, mod: "test", ...CONTENT });
    expect(brandIssuerOf(signed.token)).toBe(KID);
    expect(brandBundleOf(certificate.token, signed.token).split("~")).toHaveLength(3);
  });

  test("a brand bundle signed here passes the verifier of the SDKs", async () => {
    const { root, key, sign, certificate } = await distributionIssuer();
    const signed = await signBrandDocument(sign, inputOf(certificate.claims.exp, key.jwk));
    const bundle = brandBundleOf(certificate.token, signed.token);
    const result = await verifyBrandBundle(bundle, { product: PRODUCT, roots: [root.publicKey], now: NOW });
    expect(result.state).toEqual({ result: "valid" });
    expect(result.brand).toMatchObject({ iss: KID, aud: PRODUCT, mod: "test", ...CONTENT });
  });

  test("brand fields cannot replace the issuer or the dates of the signed document", async () => {
    const { key, sign, certificate } = await distributionIssuer();
    const signed = await signBrandDocument(sign, {
      ...inputOf(certificate.claims.exp, key.jwk),
      brand: { iss: "other", iat: 1, exp: 9_999_999_999, productName: "X" },
    });
    expect(signed.claims).toMatchObject({ iss: KID, iat: NOW, exp: certificate.claims.exp });
    expect(signed.claims.brand).toMatchObject({ iss: "other", productName: "X" });
  });

  test("a document signed by another key does not read, and a license certificate is not a distribution one", async () => {
    const { root, key, sign, certificate } = await distributionIssuer();
    const other = await generateKeyPair();
    const signed = await signBrandDocument(sign, inputOf(certificate.claims.exp, key.jwk));
    await expect(readBrandDocument(signed.token, other)).rejects.toThrow();
    const license = await issuerFor(root);
    await expect(
      readDistributionCertificate(license.certificate.token, { product: PRODUCT, publicKey: root.publicKey }),
    ).rejects.toThrow();
    await expect(
      readDistributionCertificate(certificate.token, { product: OTHER_PRODUCT, publicKey: root.publicKey }),
    ).rejects.toThrow();
  });

  test("a license certificate is refused as a distribution one with the message that says why", async () => {
    const { root } = await distributionIssuer();
    const license = await issuerFor(root);
    await expect(
      readDistributionCertificate(license.certificate.token, { product: PRODUCT, publicKey: root.publicKey }),
    ).rejects.toThrow("this is not a distribution certificate of this product");
  });

  test("a brand signature that does not verify with the issuer key is never returned", async () => {
    const { key, certificate } = await distributionIssuer();
    const broken = async () => ({ mldsa: new Uint8Array(3309), ed25519: new Uint8Array(64) });
    await expect(signBrandDocument(broken, inputOf(certificate.claims.exp, key.jwk))).rejects.toThrow();
  });

  test("a brand over the format limits does not encode", () => {
    const input = { ...CONTENT, product: PRODUCT, mode: "test" as const };
    expect(() => assertBrandEncodes(input)).not.toThrow();
    expect(() => assertBrandEncodes({ ...input, brand: { text: "x".repeat(100_000) } })).toThrow();
  });
});

describe("emission reports", () => {
  const PERIOD = "2026-10";
  const RESELLER = "rsl_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
  const WANT_REPORTS: CertificatePolicy = { ...POLICY, cap: ["license.issue", "report.sign"] };

  async function issuerWith(root: RootSigner, policy: CertificatePolicy) {
    const key = await generateKeyPair();
    const request = await issuerRequestFor({
      key,
      product: PRODUCT,
      mode: root.mode,
      sub: SUB_A,
      want: policy,
      now: NOW,
    });
    const certificate = await signIssuerCertificate(root, {
      product: PRODUCT,
      request,
      policy,
      now: NOW,
      lifetimeSeconds: 365 * DAY_SECONDS,
      graceSeconds: 0,
      newSub: () => SUB_A,
      forceSub: true,
    });
    const sign = key.signingKey;
    return { certificate, sign, key };
  }

  async function reportOf(root: RootSigner, policy = WANT_REPORTS) {
    const { certificate, sign, key } = await issuerWith(root, policy);
    const token = await signEmissionReport(sign, {
      kid: SUB_A,
      product: PRODUCT,
      mode: root.mode,
      sub: RESELLER,
      period: PERIOD,
      data: { licenses: 3 },
      now: NOW,
      verifyWith: key.jwk,
    });
    return emissionBundleOf(certificate.token, token);
  }

  test("a report signature that does not verify with the issuer key is never returned", async () => {
    const root = await rootOf();
    const key = await generateKeyPair();
    await expect(
      signEmissionReport(async () => ({ mldsa: new Uint8Array(3309), ed25519: new Uint8Array(64) }), {
        kid: SUB_A,
        product: PRODUCT,
        mode: root.mode,
        sub: RESELLER,
        period: PERIOD,
        data: { licenses: 3 },
        now: NOW,
        verifyWith: key.jwk,
      }),
    ).rejects.toThrow();
  });

  test("a report reads back under its root, and its envelope reads without verifying", async () => {
    const root = await rootOf();
    const bundle = await reportOf(root);
    const report = await readEmissionReport(bundle, { product: PRODUCT, roots: [root.publicKey], now: NOW });
    expect(report.claims).toMatchObject({ iss: SUB_A, aud: PRODUCT, sub: RESELLER, period: PERIOD, iat: NOW });
    expect(report.issuer.cap).toContain("report.sign");
    expect(emissionEnvelopeOf(bundle)).toEqual({ kid: SUB_A, period: PERIOD });
    expect(emissionEnvelopeOf("not a bundle")).toBeNull();
  });

  test("another root, another product or a certificate without report.sign do not read", async () => {
    const root = await rootOf();
    const bundle = await reportOf(root);
    const other = await rootOf();
    const read = (text: string, product: string, roots: string[]) =>
      readEmissionReport(text, { product, roots, now: NOW });
    await expect(read(bundle, PRODUCT, [other.publicKey])).rejects.toMatchObject({ code: "unknown_root" });
    await expect(read(bundle, OTHER_PRODUCT, [root.publicKey])).rejects.toMatchObject({ code: "wrong_audience" });
    const withoutCapability = await reportOf(root, { ...POLICY, cap: ["license.issue"] });
    await expect(read(withoutCapability, PRODUCT, [root.publicKey])).rejects.toMatchObject({
      code: "issuer_capability_missing",
    });
  });
});
