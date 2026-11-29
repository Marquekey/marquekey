import { describe, expect, test } from "bun:test";
import { verifyCertificate } from "./certificate.ts";
import { resolveVerifierConfig } from "./config.ts";
import { evaluateLicense, verifyLicense } from "./license.ts";
import {
  assertNotStale,
  CLOCK_ROLLBACK_SECONDS,
  type DocumentMemory,
  EMPTY_DOCUMENT_MEMORY,
  evaluateDocumentState,
  rememberDocument,
} from "./state.ts";
import { createChain, DAY, ISSUER_SUB, NOW, signCertificateOf, signLicenseOf } from "./testing/documents.ts";
import { codeOf } from "./testing/helpers.ts";
import type { ExpiredReason } from "./verifier-errors.ts";

const ISSUER = { sub: ISSUER_SUB, exp: NOW + 100 * DAY, grace: 10 * DAY };
const DOCUMENT = { sub: "lic_1", iat: NOW - DAY, exp: NOW + 30 * DAY, grace: 14 * DAY };
const NONE_REVOKED: ReadonlySet<string> = new Set();

function stateAt(now: number, overrides: Partial<Parameters<typeof evaluateDocumentState>[0]> = {}) {
  return evaluateDocumentState({
    document: DOCUMENT,
    issuer: ISSUER,
    revokedIssuers: NONE_REVOKED,
    memory: EMPTY_DOCUMENT_MEMORY,
    now,
    ...overrides,
  });
}

describe("state and clock (F 5.2)", () => {
  test("valid until exp, grace from exp until graceUntil, document_expired from graceUntil", () => {
    const graceUntil = DOCUMENT.exp + DOCUMENT.grace;
    expect(stateAt(DOCUMENT.exp - 1)).toEqual({ state: { result: "valid" }, graceUntil });
    expect(stateAt(DOCUMENT.exp).state).toEqual({ result: "grace" });
    expect(stateAt(graceUntil - 1).state).toEqual({ result: "grace" });
    expect(stateAt(graceUntil).state).toEqual({ result: "expired", reason: "document_expired" });
  });

  test("a grace of 0 goes from valid to document_expired at exp", () => {
    const document = { ...DOCUMENT, grace: 0 };
    expect(stateAt(DOCUMENT.exp - 1, { document }).state).toEqual({ result: "valid" });
    expect(stateAt(DOCUMENT.exp, { document }).state).toEqual({ result: "expired", reason: "document_expired" });
  });

  test("graceUntil is capped by cert.exp + cert.grace, and reaching it is issuer_expired", () => {
    const issuer = { ...ISSUER, exp: DOCUMENT.exp, grace: DAY };
    const capped = DOCUMENT.exp + DAY;
    expect(stateAt(capped - 1, { issuer })).toEqual({ state: { result: "grace" }, graceUntil: capped });
    expect(stateAt(capped, { issuer }).state).toEqual({ result: "expired", reason: "issuer_expired" });
  });

  test("a stored document with now before nbf - 300 stays valid; the state never rejects", () => {
    expect(stateAt(DOCUMENT.iat - 3_600).state).toEqual({ result: "valid" });
  });

  test("maxIat beyond now + 86400 + 300 is clock_rollback and the state recovers once the clock is fixed", () => {
    const memory: DocumentMemory = { maxIat: NOW + 5 * DAY, maxIatBySub: {} };
    const edge = memory.maxIat - CLOCK_ROLLBACK_SECONDS - 300;
    expect(stateAt(edge - 1, { memory }).state).toEqual({ result: "expired", reason: "clock_rollback" });
    expect(stateAt(edge, { memory }).state).toEqual({ result: "valid" });
    expect(stateAt(NOW + 5 * DAY, { memory }).state).toEqual({ result: "valid" });
  });

  test("the iat of the evaluated document counts for clock_rollback even before it is remembered", () => {
    const document = { ...DOCUMENT, iat: NOW + 2 * DAY };
    expect(stateAt(NOW, { document }).state).toEqual({ result: "expired", reason: "clock_rollback" });
  });

  test("issuer_revoked wins over clock_rollback and issuer_expired", () => {
    const revokedIssuers = new Set([ISSUER_SUB]);
    const memory: DocumentMemory = { maxIat: NOW + 5 * DAY, maxIatBySub: {} };
    expect(stateAt(NOW, { revokedIssuers, memory }).state).toEqual({ result: "expired", reason: "issuer_revoked" });
    const afterIssuer = ISSUER.exp + ISSUER.grace;
    expect(stateAt(afterIssuer, { revokedIssuers }).state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(stateAt(afterIssuer, { memory }).state).toEqual({ result: "expired", reason: "issuer_expired" });
  });

  test("clock_rollback wins over issuer_expired", () => {
    const memory: DocumentMemory = { maxIat: ISSUER.exp + ISSUER.grace + 2 * DAY, maxIatBySub: {} };
    expect(stateAt(ISSUER.exp + ISSUER.grace, { memory }).state).toEqual({
      result: "expired",
      reason: "clock_rollback",
    });
  });
});

describe("stored documents (F 5.2)", () => {
  test("a document with the same sub and a lower iat than the stored one is stale_document", async () => {
    const memory = rememberDocument(EMPTY_DOCUMENT_MEMORY, { sub: "lic_1", iat: NOW });
    expect(await codeOf(() => assertNotStale({ sub: "lic_1", iat: NOW - 1 }, memory))).toBe("stale_document");
    expect(await codeOf(() => assertNotStale({ sub: "lic_1", iat: NOW }, memory))).toBe("ok");
    expect(await codeOf(() => assertNotStale({ sub: "lic_2", iat: NOW - DAY }, memory))).toBe("ok");
  });

  test("maxIat and maxIatBySub only grow, and subs that look like object members are plain keys", async () => {
    let memory = rememberDocument(EMPTY_DOCUMENT_MEMORY, { sub: "constructor", iat: NOW });
    memory = rememberDocument(memory, { sub: "__proto__", iat: NOW - DAY });
    memory = rememberDocument(memory, { sub: "constructor", iat: NOW - 2 * DAY });
    expect(memory.maxIat).toBe(NOW);
    expect(Object.getOwnPropertyDescriptor(memory.maxIatBySub, "constructor")?.value).toBe(NOW);
    expect(Object.hasOwn(memory.maxIatBySub, "__proto__")).toBe(true);
    expect(await codeOf(() => assertNotStale({ sub: "toString", iat: 0 }, memory))).toBe("ok");
    expect(await codeOf(() => assertNotStale({ sub: "__proto__", iat: NOW - 2 * DAY }, memory))).toBe("stale_document");
  });
});

describe("license state with entitlements (F 4.7 and 4.12)", () => {
  async function verifiedChain() {
    const chain = await createChain();
    const config = await resolveVerifierConfig(chain.config);
    const certificate = await verifyCertificate(await signCertificateOf(chain), {
      config,
      capability: "license.issue",
      now: NOW,
    });
    const license = await verifyLicense(await signLicenseOf(chain), certificate, { config, now: NOW });
    return { chain, certificate, license };
  }

  test("issuer_revoked returns no features and no limits", async () => {
    const { certificate, license } = await verifiedChain();
    const status = evaluateLicense({
      certificate,
      license,
      revokedIssuers: new Set([ISSUER_SUB]),
      memory: EMPTY_DOCUMENT_MEMORY,
      now: NOW,
    });
    expect(status.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(status.features).toEqual([]);
    expect(status.limits).toEqual({});
  });

  test("every other expired reason keeps the entitlements", async () => {
    const { chain, certificate, license } = await verifiedChain();
    const graceUntil = license.claims.exp + license.claims.grace;
    const cases: [number, DocumentMemory, ExpiredReason][] = [
      [graceUntil, EMPTY_DOCUMENT_MEMORY, "document_expired"],
      [certificate.claims.exp + certificate.claims.grace, EMPTY_DOCUMENT_MEMORY, "issuer_expired"],
      [NOW - 2 * DAY, rememberDocument(EMPTY_DOCUMENT_MEMORY, license.claims), "clock_rollback"],
    ];
    for (const [now, memory, reason] of cases) {
      const status = evaluateLicense({ certificate, license, revokedIssuers: NONE_REVOKED, memory, now });
      expect(status.state).toEqual({ result: "expired", reason });
      expect(status.features).toEqual(chain.license.features);
      expect(status.limits).toEqual(chain.license.limits);
    }
  });
});

describe("clock rollback against offline responses and future iat (F 4.3 and 5.2)", () => {
  async function chainAt(overrides: { iat: number; nbf: number; exp: number }, now: number) {
    const chain = await createChain();
    const longLived = { ...chain, certificate: { ...chain.certificate, exp: NOW + 800 * DAY } };
    const config = await resolveVerifierConfig(longLived.config);
    const certificate = await verifyCertificate(await signCertificateOf(longLived), {
      config,
      capability: "license.issue",
      now,
    });
    const license = await verifyLicense(await signLicenseOf(longLived, { ...overrides, cte: undefined }), certificate, {
      config,
      now,
    });
    return evaluateLicense({ certificate, license, revokedIssuers: NONE_REVOKED, memory: EMPTY_DOCUMENT_MEMORY, now });
  }

  test("an offline response with nbf = iat - 86400 installs and is valid on a clock up to 86400 + 300 behind", async () => {
    const dates = { iat: NOW, nbf: NOW - DAY, exp: NOW + 30 * DAY };
    const edge = NOW - DAY - 300;
    expect((await chainAt(dates, edge)).state).toEqual({ result: "valid" });
    expect(await codeOf(() => chainAt(dates, edge - 1))).toBe("not_yet_valid");
    const stored = { ...DOCUMENT, iat: NOW };
    expect(stateAt(edge - 1, { document: stored }).state).toEqual({ result: "expired", reason: "clock_rollback" });
  });

  test("a future iat stretches the life past mdl by at most 86400 + 300 seconds; more is clock_rollback", async () => {
    const mdl = 400 * DAY;
    const stretch = DAY + 300;
    const atBound = { iat: NOW + stretch, nbf: NOW - 300, exp: NOW + stretch + mdl };
    const status = await chainAt(atBound, NOW);
    expect(status.state).toEqual({ result: "valid" });
    expect(atBound.exp - NOW).toBe(mdl + stretch);
    const beyond = { iat: NOW + stretch + 1, nbf: NOW - 300, exp: NOW + stretch + 1 + mdl };
    expect((await chainAt(beyond, NOW)).state).toEqual({ result: "expired", reason: "clock_rollback" });
  });
});
