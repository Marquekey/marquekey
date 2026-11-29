import { describe, expect, test } from "bun:test";
import { formatBundle } from "./bundle.ts";
import { LICENSE_TYP } from "./grammar.ts";
import { encodePublicKey, thumbprint } from "./keys.ts";
import type { LicenseInput } from "./license.ts";
import { requestFingerprint } from "./requests.ts";
import {
  bundleOf,
  type Chain,
  createChain,
  DAY,
  ISSUER_SUB,
  NOW,
  signCertificateOf,
  signLicenseOf,
  signRevocationOf,
} from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";
import type { BundleVerifierOptions, StoredRevocations } from "./verifier.ts";
import { FormatError } from "./verifier-errors.ts";
import { verifyBundle as verifyDevelopmentBundle } from "./verify.dev-root.ts";
import { verifyBundle } from "./verify.ts";

const REVOKED = [{ kid: ISSUER_SUB, at: NOW - DAY }];

function optionsOf(chain: Chain, extra: Partial<BundleVerifierOptions> = {}): BundleVerifierOptions {
  return { ...chain.config, now: NOW, ...extra };
}

async function bundleWith(chain: Chain, overrides: Partial<LicenseInput>): Promise<string> {
  return formatBundle({
    leafTyp: LICENSE_TYP,
    certificate: await signCertificateOf(chain),
    leaf: await signLicenseOf(chain, overrides),
  });
}

async function failureOf(run: () => Promise<unknown>): Promise<{ code: string; cause?: unknown }> {
  try {
    await run();
    return { code: "ok" };
  } catch (error) {
    if (!(error instanceof FormatError)) {
      throw error;
    }
    return error.cause === undefined ? { code: error.code } : { code: error.code, cause: error.cause };
  }
}

async function storedOf(chain: Chain, seq: number, revoked = REVOKED): Promise<StoredRevocations> {
  return { [chain.root.kid]: { seq, token: await signRevocationOf(chain, { seq, revoked }) } };
}

describe("verifyBundle (F 5.1 and 5.2)", () => {
  test("a valid bundle returns the state, the entitlements and the memory to store", async () => {
    const chain = await createChain();
    const result = await verifyBundle(await bundleOf(chain), optionsOf(chain));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.features).toEqual(chain.license.features);
    expect(result.limits).toEqual(chain.license.limits);
    expect(result.license).toEqual(chain.license);
    expect(result.certificate).toEqual(chain.certificate);
    expect(result.graceUntil).toBe(chain.license.exp + chain.license.grace);
    expect(result.warnings).toEqual([]);
    expect(result.memory).toEqual({ maxIat: NOW, maxSeenNow: NOW, maxIatBySub: { [chain.license.sub]: NOW } });
    expect(result.revocations).toEqual({});
  });

  test("the bundle is trimmed and its prefix checked before anything else", async () => {
    const chain = await createChain();
    const bundle = await bundleOf(chain);
    expect((await verifyBundle(`\n ${bundle}\r\n`, optionsOf(chain))).state).toEqual({ result: "valid" });
    expect(await codeOf(() => verifyBundle(`mkb2${bundle.slice(4)}`, optionsOf(chain)))).toBe("unsupported_version");
    expect(await codeOf(() => verifyBundle(`MKB1${bundle.slice(4)}`, optionsOf(chain)))).toBe("unsupported_version");
    expect(await codeOf(() => verifyBundle(`${bundle}~`, optionsOf(chain)))).toBe("malformed");
  });

  test("a leaf in the certificate position is typ_mismatch even from an unknown root", async () => {
    const chain = await createChain();
    const other = await createChain();
    const swapped = `mkb1~${await signLicenseOf(chain)}~${await signCertificateOf(chain)}`;
    expect(await codeOf(() => verifyBundle(swapped, optionsOf(other)))).toBe("typ_mismatch");
  });

  test("an issuer revoked by the bundle list is expired without grace and without entitlements", async () => {
    const chain = await createChain();
    const bundle = await bundleOf(chain, await signRevocationOf(chain, { seq: 5, revoked: REVOKED }));
    const result = await verifyBundle(bundle, optionsOf(chain));
    expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.features).toEqual([]);
    expect(result.limits).toEqual({});
    const inGrace = await verifyBundle(bundle, optionsOf(chain, { now: chain.license.exp + DAY }));
    expect(inGrace.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.memory).toEqual({ maxIat: 0, maxSeenNow: NOW, maxIatBySub: {} });
    expect(result.revocations[chain.root.kid]?.seq).toBe(5);
  });

  test("a document with an old iat from a revoked issuer is still revoked", async () => {
    const chain = await createChain();
    const leaf = await signLicenseOf(chain, { iat: NOW - 20 * DAY, nbf: NOW - 20 * DAY, exp: NOW + DAY });
    const revocation = await signRevocationOf(chain, { revoked: [{ kid: ISSUER_SUB, at: NOW }] });
    const bundle = formatBundle({
      leafTyp: LICENSE_TYP,
      certificate: await signCertificateOf(chain),
      leaf,
      revocation,
    });
    expect((await verifyBundle(bundle, optionsOf(chain))).state).toEqual({
      result: "expired",
      reason: "issuer_revoked",
    });
  });

  test("the static revokedIssuers list and a stored list revoke too", async () => {
    const chain = await createChain();
    const bundle = await bundleOf(chain);
    const fromStatic = await verifyBundle(bundle, optionsOf(chain, { revokedIssuers: [ISSUER_SUB] }));
    expect(fromStatic.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    const stored = await storedOf(chain, 9);
    const fromStored = await verifyBundle(bundle, optionsOf(chain, { revocations: stored }));
    expect(fromStored.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(fromStored.revocations).toEqual(stored);
    expect(await codeOf(() => verifyBundle(bundle, optionsOf(chain, { revokedIssuers: ["iss 1"] })))).toBe(
      "invalid_config",
    );
    for (const now of [Number.NaN, NOW + 0.5, -1]) {
      expect(await codeOf(() => verifyBundle(bundle, optionsOf(chain, { now })))).toBe("invalid_config");
    }
  });

  test("a bundle list with a lower or equal seq never replaces the stored one", async () => {
    const chain = await createChain();
    const stored = await storedOf(chain, 10);
    for (const seq of [9, 10]) {
      const bundle = await bundleOf(chain, await signRevocationOf(chain, { seq, revoked: [] }));
      const result = await verifyBundle(bundle, optionsOf(chain, { revocations: stored }));
      expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
      expect(result.revocations).toEqual(stored);
    }
  });

  test("a bundle list with a higher seq replaces the stored one for its root", async () => {
    const chain = await createChain();
    const stored = await storedOf(chain, 10, []);
    const revocation = await signRevocationOf(chain, { seq: 11, revoked: REVOKED });
    const result = await verifyBundle(await bundleOf(chain, revocation), optionsOf(chain, { revocations: stored }));
    expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.revocations).toEqual({ [chain.root.kid]: { seq: 11, token: revocation } });
  });

  test("the revoked set is the union of the lists of every configured root", async () => {
    const chain = await createChain();
    const second = await generateKey();
    const secondKid = await thumbprint(second.publicKey);
    const config = { ...chain.config, roots: [...chain.config.roots, encodePublicKey("live", second.publicKey)] };
    const secondList = await signRevocationOf(chain, { iss: secondKid, seq: 3, revoked: REVOKED }, second.privateKey);
    const firstList = await signRevocationOf(chain, { seq: 50, revoked: [] });
    const result = await verifyBundle(await bundleOf(chain, firstList), {
      ...config,
      now: NOW,
      revocations: { [secondKid]: { seq: 3, token: secondList } },
    });
    expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.revocations).toEqual({
      [secondKid]: { seq: 3, token: secondList },
      [chain.root.kid]: { seq: 50, token: firstList },
    });
    const misfiled = await verifyBundle(await bundleOf(chain), {
      ...config,
      now: NOW,
      revocations: { [chain.root.kid]: { seq: 3, token: secondList } },
    });
    expect(misfiled.state).toEqual({ result: "valid" });
    expect(misfiled.warnings).toEqual(["revocation_ignored"]);
  });

  test("a third part that does not verify is ignored with revocation_ignored and the bundle is accepted", async () => {
    const chain = await createChain();
    const stranger = await generateKey();
    const strangerKid = await thumbprint(stranger.publicKey);
    const thirdParts = [
      await signRevocationOf(chain, { iss: strangerKid, revoked: REVOKED }, stranger.privateKey),
      await signRevocationOf(chain, { revoked: REVOKED }, stranger.privateKey),
      await signRevocationOf(chain, { aud: "prod_other", revoked: REVOKED }),
      await signRevocationOf(chain, { mod: "test", revoked: REVOKED }),
      "abc",
      "e30.e30.e30",
    ];
    for (const third of thirdParts) {
      const bundle = `${await bundleOf(chain)}~${third}`;
      const result = await verifyBundle(bundle, optionsOf(chain));
      expect(result.state).toEqual({ result: "valid" });
      expect(result.warnings).toEqual(["revocation_ignored"]);
      expect(result.revocations).toEqual({});
    }
  });

  test("a stored list that does not verify is dropped with revocation_ignored; one of an unconfigured root is dropped silently", async () => {
    const chain = await createChain();
    const other = await createChain();
    const bundle = await bundleOf(chain);
    const corrupt = { [chain.root.kid]: { seq: 1, token: "abc" } };
    const misplaced = { [chain.root.kid]: (await storedOf(other, 4))[other.root.kid] ?? { seq: 0, token: "" } };
    for (const revocations of [corrupt, misplaced]) {
      const result = await verifyBundle(bundle, optionsOf(chain, { revocations }));
      expect(result.state).toEqual({ result: "valid" });
      expect(result.warnings).toEqual(["revocation_ignored"]);
      expect(result.revocations).toEqual({});
    }
    const unconfigured = await verifyBundle(bundle, optionsOf(chain, { revocations: await storedOf(other, 4) }));
    expect(unconfigured.warnings).toEqual([]);
    expect(unconfigured.revocations).toEqual({});
  });

  test("a bundle with an iat lower than the stored one for its sub is stale_document", async () => {
    const chain = await createChain();
    const memory = { maxIat: NOW + DAY, maxIatBySub: { [chain.license.sub]: NOW + 1 } };
    expect(await codeOf(async () => verifyBundle(await bundleOf(chain), optionsOf(chain, { memory })))).toBe(
      "stale_document",
    );
    const same = { maxIat: NOW, maxSeenNow: NOW, maxIatBySub: { [chain.license.sub]: NOW } };
    expect((await verifyBundle(await bundleOf(chain), optionsOf(chain, { memory: same }))).memory).toEqual(same);
  });

  test("an expired result keeps the memory but the clock mark; a clock rollback is expired until the clock is fixed", async () => {
    const chain = await createChain();
    const memory = { maxIat: NOW + 3 * DAY, maxIatBySub: {} };
    const rolledBack = await verifyBundle(await bundleOf(chain), optionsOf(chain, { memory }));
    expect(rolledBack.state).toEqual({ result: "expired", reason: "clock_rollback" });
    expect(rolledBack.memory).toEqual({ ...memory, maxSeenNow: NOW });
    const fixed = await verifyBundle(await bundleOf(chain), optionsOf(chain, { memory, now: NOW + 2 * DAY }));
    expect(fixed.state).toEqual({ result: "valid" });
    expect(fixed.memory).toEqual({
      maxIat: NOW + 3 * DAY,
      maxSeenNow: NOW + 2 * DAY,
      maxIatBySub: { [chain.license.sub]: NOW },
    });
  });

  test("the clock high-water mark: a clock held back more than a day after a later read is clock_rollback", async () => {
    const chain = await createChain();
    const bundle = await bundleOf(chain);
    const later = await verifyBundle(bundle, optionsOf(chain, { now: NOW + 10 * DAY }));
    expect(later.memory.maxSeenNow).toBe(NOW + 10 * DAY);
    const heldBack = await verifyBundle(bundle, optionsOf(chain, { memory: later.memory, installed: true }));
    expect(heldBack.state).toEqual({ result: "expired", reason: "clock_rollback" });
    expect(heldBack.memory).toEqual(later.memory);
    const small = { ...later.memory, maxSeenNow: NOW + DAY + 300 };
    const tolerated = await verifyBundle(bundle, optionsOf(chain, { memory: small, installed: true }));
    expect(tolerated.state).toEqual({ result: "valid" });
    const past = { ...later.memory, maxSeenNow: NOW + DAY + 301 };
    const rolled = await verifyBundle(bundle, optionsOf(chain, { memory: past, installed: true }));
    expect(rolled.state).toEqual({ result: "expired", reason: "clock_rollback" });
    const legacy = await verifyBundle(bundle, optionsOf(chain, { memory: { maxIat: NOW, maxIatBySub: {} } }));
    expect([legacy.state.result, legacy.memory.maxSeenNow]).toEqual(["valid", NOW]);
  });

  test("warnings are reported once: a future iat in certificate and leaf is a single clock_skew", async () => {
    const chain = await createChain();
    const future = NOW + 3_600;
    const certificate = await signCertificateOf(chain, { iat: future });
    const leaf = await signLicenseOf(chain, { iat: future });
    const bundle = formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf });
    expect((await verifyBundle(bundle, optionsOf(chain))).warnings).toEqual(["clock_skew"]);
  });
});

describe("verifyBundle configuration and state (F 4.12 invalid_config)", () => {
  test("every malformed option is invalid_config, never a TypeError", async () => {
    const chain = await createChain();
    const bundle = await bundleOf(chain);
    const token = await signRevocationOf(chain);
    const cases: Partial<Record<keyof BundleVerifierOptions, unknown>>[] = [
      { now: Number.NaN },
      { now: NOW + 0.5 },
      { now: -1 },
      { now: "now" },
      { revokedIssuers: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ" },
      { revokedIssuers: ["x:y.z"] },
      { revokedIssuers: [42] },
      { memory: null },
      { memory: { maxIat: NOW } },
      { memory: { maxIat: -1, maxIatBySub: {} } },
      { memory: { maxIat: NOW, maxSeenNow: -1, maxIatBySub: {} } },
      { memory: { maxIat: NOW, maxSeenNow: "NOW", maxIatBySub: {} } },
      { memory: { maxIat: NOW, maxSeenNow: null, maxIatBySub: {} } },
      { memory: { maxIat: NOW, maxIatBySub: { "lic 1": NOW } } },
      { memory: { maxIat: NOW, maxIatBySub: { lic_1: "NOW" } } },
      { memory: { maxIat: NOW, maxIatBySub: {}, recentReqs: "req" } },
      { memory: { maxIat: NOW, maxIatBySub: {}, recentReqs: ["not a fingerprint"] } },
      { memory: { maxIat: NOW, maxIatBySub: {}, recentReqs: Array.from({ length: 9 }, () => chain.root.kid) } },
      { fromFile: "yes" },
      { installed: 1 },
      { revocations: [] },
      { revocations: { [chain.root.kid]: token } },
      { revocations: { [chain.root.kid]: { seq: "1", token } } },
      { revocations: { [chain.root.kid]: { seq: 1 } } },
      { revocations: { "not a kid": { seq: 1, token } } },
      { roots: "mk_pub_live_x" },
      { roots: [42] },
      { roots: undefined },
      { instance: 42 },
    ];
    for (const extra of cases) {
      const options = { ...optionsOf(chain), ...extra } as BundleVerifierOptions;
      expect(await codeOf(() => verifyBundle(bundle, options))).toBe("invalid_config");
    }
    expect(await codeOf(() => verifyBundle(bundle, null as unknown as BundleVerifierOptions))).toBe("invalid_config");
  });

  test("a revoked issuer with a leaf older than the stored one is issuer_revoked, not stale_document", async () => {
    const chain = await createChain();
    const memory = { maxIat: NOW, maxSeenNow: NOW, maxIatBySub: { [chain.license.sub]: NOW + 1 } };
    const bundle = await bundleOf(chain, await signRevocationOf(chain, { revoked: REVOKED }));
    const result = await verifyBundle(bundle, optionsOf(chain, { memory }));
    expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.memory).toEqual(memory);
  });

  test("only lists of the document mode revoke, and the dev root never signs a counted list", async () => {
    const chain = await createChain("dev");
    const live = await generateKey();
    const liveKid = await thumbprint(live.publicKey);
    const config = { ...chain.config, roots: [encodePublicKey("live", live.publicKey)] };
    const liveList = await signRevocationOf(chain, { iss: liveKid, mod: "live", revoked: REVOKED }, live.privateKey);
    const fromLive = await verifyDevelopmentBundle(await bundleOf(chain, liveList), { ...config, now: NOW });
    expect(fromLive.state).toEqual({ result: "valid" });
    expect(fromLive.revocations).toEqual({ [liveKid]: { seq: NOW, token: liveList } });
    const devList = await signRevocationOf(chain, { mod: "dev", revoked: REVOKED });
    const fromDev = await verifyDevelopmentBundle(await bundleOf(chain, devList), { ...config, now: NOW });
    expect(fromDev.state).toEqual({ result: "valid" });
    expect(fromDev.warnings).toEqual(["revocation_ignored"]);
  });
});

describe("offline response bound to a request (F 5.5)", () => {
  test("from a file, a req among the last 8 requests is valid and one outside is instance_mismatch with request_mismatch", async () => {
    const chain = await createChain();
    const recentReqs = await Promise.all(Array.from({ length: 8 }, (_, index) => requestFingerprint(`req-${index}`)));
    const memory = { maxIat: 0, maxIatBySub: {}, recentReqs };
    const answered = await bundleWith(chain, { req: recentReqs[0] });
    const options = optionsOf(chain, { memory, fromFile: true });
    expect((await verifyBundle(answered, options)).state).toEqual({ result: "valid" });
    expect((await verifyBundle(answered, options)).memory.recentReqs).toEqual(recentReqs.slice(1));
    const other = await bundleWith(chain, { req: await requestFingerprint("req-9") });
    expect(await failureOf(() => verifyBundle(other, options))).toEqual({
      code: "instance_mismatch",
      cause: "request_mismatch",
    });
    const withoutMemory = optionsOf(chain, { fromFile: true });
    expect(await failureOf(() => verifyBundle(answered, withoutMemory))).toEqual({
      code: "instance_mismatch",
      cause: "request_mismatch",
    });
  });

  test("without req, or not from a file, the request is not checked", async () => {
    const chain = await createChain();
    const unbound = optionsOf(chain, { fromFile: true });
    expect((await verifyBundle(await bundleOf(chain), unbound)).state).toEqual({ result: "valid" });
    const network = await bundleWith(chain, { req: await requestFingerprint("req-9") });
    expect((await verifyBundle(network, optionsOf(chain))).state).toEqual({ result: "valid" });
  });

  test("a bundle of another instance is instance_mismatch without cause, checked before req", async () => {
    const chain = await createChain();
    const bundle = await bundleWith(chain, { cnf: { jkt: chain.root.kid }, req: await requestFingerprint("req-9") });
    expect(await failureOf(() => verifyBundle(bundle, optionsOf(chain, { fromFile: true })))).toEqual({
      code: "instance_mismatch",
    });
  });
});

describe("stored documents and the clock (F 5.2)", () => {
  test("an installed document with now before nbf - 300 is valid; a new one is not_yet_valid", async () => {
    const chain = await createChain();
    const nbf = NOW + DAY;
    const leafAhead = await bundleWith(chain, { nbf, exp: NOW + 30 * DAY });
    expect(await codeOf(() => verifyBundle(leafAhead, optionsOf(chain)))).toBe("not_yet_valid");
    expect((await verifyBundle(leafAhead, optionsOf(chain, { installed: true }))).state).toEqual({ result: "valid" });
    const certificateAhead = formatBundle({
      leafTyp: LICENSE_TYP,
      certificate: await signCertificateOf(chain, { nbf }),
      leaf: await signLicenseOf(chain),
    });
    expect(await codeOf(() => verifyBundle(certificateAhead, optionsOf(chain)))).toBe("not_yet_valid");
    const installed = await verifyBundle(certificateAhead, optionsOf(chain, { installed: true }));
    expect(installed.state).toEqual({ result: "valid" });
  });

  test("an installed document is never stale_document against the memory it already fed", async () => {
    const chain = await createChain();
    const memory = { maxIat: NOW + 1, maxSeenNow: NOW + 1, maxIatBySub: { [chain.license.sub]: NOW + 1 } };
    const options = optionsOf(chain, { memory, installed: true });
    const result = await verifyBundle(await bundleOf(chain), options);
    expect(result.state).toEqual({ result: "valid" });
    expect(result.memory).toEqual(memory);
  });
});

describe("development root by build (F 5.7 and 4.12)", () => {
  test("the default build ignores devRoot with dev_root_ignored and still verifies with the normal roots", async () => {
    const chain = await createChain();
    const devRoot = encodePublicKey("dev", (await generateKey()).publicKey);
    const result = await verifyBundle(await bundleOf(chain), optionsOf(chain, { devRoot }));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.warnings).toEqual(["dev_root_ignored"]);
    const invalid = await verifyBundle(await bundleOf(chain), optionsOf(chain, { devRoot: "mk_pub_dev_x" }));
    expect(invalid.warnings).toEqual(["dev_root_ignored"]);
  });

  test("a dev document is unknown_root in the default build and valid in the development build", async () => {
    const chain = await createChain("dev");
    const bundle = await bundleOf(chain);
    expect(await codeOf(() => verifyBundle(bundle, optionsOf(chain)))).toBe("unknown_root");
    const result = await verifyDevelopmentBundle(bundle, optionsOf(chain));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.warnings).toEqual([]);
    const { devRoot: _, ...withoutDevRoot } = chain.config;
    expect(await codeOf(() => verifyDevelopmentBundle(bundle, { ...withoutDevRoot, now: NOW }))).toBe("unknown_root");
  });
});

describe("clock moved forward and corrected (F 5.2, rules a and b)", () => {
  const AHEAD = 7 * DAY;

  async function boundCase() {
    const chain = await createChain();
    const req = await requestFingerprint("refresh-canon");
    const others = await Promise.all([1, 2].map((index) => requestFingerprint(`req-${index}`)));
    const memory = { maxIat: NOW, maxSeenNow: NOW + AHEAD, maxIatBySub: {}, recentReqs: [...others, req] };
    return { chain, req, others, memory, bundle: await bundleWith(chain, { req }) };
  }

  test("a document bound to a recent request lowers the mark to its iat and consumes the request", async () => {
    const { chain, others, memory, bundle } = await boundCase();
    const result = await verifyBundle(bundle, optionsOf(chain, { memory }));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.memory.maxSeenNow).toBe(NOW);
    expect(result.memory.recentReqs).toEqual(others);
  });

  test("the same document again, with the request consumed, does not lower the mark", async () => {
    const { chain, others, memory, bundle } = await boundCase();
    const consumed = { ...memory, recentReqs: others };
    const result = await verifyBundle(bundle, optionsOf(chain, { memory: consumed }));
    expect(result.state).toEqual({ result: "expired", reason: "clock_rollback" });
    expect(result.memory.maxSeenNow).toBe(NOW + AHEAD);
    expect(result.memory.recentReqs).toEqual(others);
  });

  test("a document without req, an installed reread and a document born expired keep the mark", async () => {
    const { chain, memory, bundle } = await boundCase();
    const unbound = await verifyBundle(await bundleOf(chain), optionsOf(chain, { memory }));
    expect(unbound.state).toEqual({ result: "expired", reason: "clock_rollback" });
    const reread = await verifyBundle(bundle, optionsOf(chain, { memory, installed: true }));
    expect(reread.state).toEqual({ result: "expired", reason: "clock_rollback" });
    expect(reread.memory.recentReqs).toEqual(memory.recentReqs);
    const late = chain.license.exp + chain.license.grace + DAY;
    const expired = await verifyBundle(
      bundle,
      optionsOf(chain, { memory: { ...memory, maxSeenNow: late }, now: late }),
    );
    expect(expired.state).toEqual({ result: "expired", reason: "document_expired" });
    expect(expired.memory.recentReqs).toEqual(memory.recentReqs);
  });

  test("a now past graceUntil leaves the mark at graceUntil, not at now", async () => {
    const chain = await createChain();
    const graceUntil = chain.license.exp + chain.license.grace;
    const result = await verifyBundle(await bundleOf(chain), optionsOf(chain, { now: NOW + 365 * DAY }));
    expect(result.state).toEqual({ result: "expired", reason: "document_expired" });
    expect(result.memory.maxSeenNow).toBe(graceUntil);
    const inside = await verifyBundle(await bundleOf(chain), optionsOf(chain, { now: NOW + DAY }));
    expect(inside.memory.maxSeenNow).toBe(NOW + DAY);
  });
});

describe("license meta numbers (spec 01 5.12)", () => {
  test("meta numbers come back as numbers when no precision is lost and as their lexeme otherwise", async () => {
    const chain = await createChain();
    const bundle = await bundleWith(chain, {
      meta: { ratio: 1.5, offset: -2, big: 1e21, list: [0.25, -1] },
      msv: 1,
    });
    const result = await verifyBundle(bundle, optionsOf(chain));
    expect(result.license.meta).toEqual({ ratio: 1.5, offset: -2, big: 1e21, list: [0.25, -1] });
    expect(JSON.stringify(result.license.meta)).toBe('{"ratio":1.5,"offset":-2,"big":1e+21,"list":[0.25,-1]}');
  });
});
