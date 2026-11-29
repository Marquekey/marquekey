import { describe, expect, test } from "bun:test";
import { type VerifiedCertificate, verifyCertificate } from "./certificate.ts";
import { resolveVerifierConfig } from "./config.ts";
import { decodeBase64url } from "./encoding.ts";
import { DEV_DOCUMENT_MAX_LIFETIME_SECONDS } from "./grammar.ts";
import { signCompactJws } from "./jws.ts";
import { type LicenseInput, signLicense, verifyLicense } from "./license.ts";
import * as mldsa from "./mldsa.webcrypto.ts";
import {
  type Chain,
  createChain,
  DAY,
  ISSUER_SUB,
  NOW,
  signCertificateOf,
  signLicenseOf,
  signRawJws,
} from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

const ED25519_PKCS8_PREFIX = [
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

async function certificateOf(chain: Chain): Promise<VerifiedCertificate> {
  const config = await resolveVerifierConfig(chain.config);
  return verifyCertificate(await signCertificateOf(chain), { config, capability: "license.issue", now: NOW });
}

async function verifyWith(token: string, chain: Chain, now = NOW) {
  const config = await resolveVerifierConfig(chain.config);
  return verifyLicense(token, await certificateOf(chain), { config, now });
}

async function codeOfLicense(chain: Chain, overrides: Partial<LicenseInput>, now = NOW): Promise<string> {
  return codeOf(async () => verifyWith(await signLicenseOf(chain, overrides), chain, now));
}

function signPayload(chain: Chain, payload: Record<string, unknown>): Promise<string> {
  return signCompactJws({ typ: "license+jwt", kid: ISSUER_SUB, payload }, chain.issuer.privateKey);
}

describe("license document (F 4.3 and 5.1 step 4)", () => {
  test("a license signed by the certified issuer verifies and returns its claims", async () => {
    const chain = await createChain();
    const verified = await verifyWith(await signLicenseOf(chain), chain);
    expect(verified.claims).toEqual(chain.license);
    expect(verified.warnings).toEqual([]);
  });

  test("unknown claims are ignored and a missing or unknown term is fixed", async () => {
    const chain = await createChain();
    const token = await signPayload(chain, { ...chain.license, term: undefined, extra: { any: true } });
    const { claims } = await verifyWith(token, chain);
    expect(claims.term).toEqual({ kind: "fixed" });
    expect(Object.hasOwn(claims, "extra")).toBe(false);
    for (const term of [{ kind: "lifetime" }, { kind: "subscription", interval: "P0M" }, { kind: "subscription" }]) {
      const verified = await verifyWith(await signPayload(chain, { ...chain.license, term }), chain);
      expect(verified.claims.term).toEqual({ kind: "fixed" });
    }
    const trial = await verifyWith(await signLicenseOf(chain, { term: { kind: "trial" } }), chain);
    expect(trial.claims.term).toEqual({ kind: "trial" });
  });

  test("an envelope with crit, another alg or the certificate typ in the leaf position fails with its code", async () => {
    const chain = await createChain();
    const payload = JSON.stringify(chain.license);
    const cases: [string, string][] = [
      [`{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${ISSUER_SUB}","crit":["exp"]}`, "crit_present"],
      [`{"alg":"none","typ":"license+jwt","kid":"${ISSUER_SUB}"}`, "unsupported_alg"],
      [`{"alg":"mldsa65-ed25519","typ":"issuer+jwt","kid":"${ISSUER_SUB}"}`, "typ_mismatch"],
      [`{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${ISSUER_SUB}","x5u":"https://a.b"}`, "malformed"],
    ];
    for (const [header, code] of cases) {
      expect(
        await codeOf(async () => verifyWith(await signRawJws(header, payload, chain.issuer.privateKey), chain)),
      ).toBe(code);
    }
  });

  test("a leaf signed by a key other than the certificate's is bad_signature", async () => {
    const chain = await createChain();
    const stranger = await generateKey();
    const token = await signCompactJws(
      { typ: "license+jwt", kid: ISSUER_SUB, payload: { ...chain.license } },
      stranger.privateKey,
    );
    expect(await codeOf(() => verifyWith(token, chain))).toBe("bad_signature");
  });

  test("kid or iss distinct from the certificate sub, a missing claim, a wrong type, iat or nbf after exp, or msv without meta is malformed", async () => {
    const chain = await createChain();
    const cases: Record<string, unknown>[] = [
      { ...chain.license, iss: "iss_other" },
      { ...chain.license, cnf: undefined },
      { ...chain.license, cnf: { jkt: "short" } },
      { ...chain.license, cus: undefined },
      { ...chain.license, grace: -1 },
      { ...chain.license, aud: [chain.license.aud] },
      { ...chain.license, features: ["*"] },
      { ...chain.license, features: ["sso", "sso"] },
      { ...chain.license, features: ["SSO"] },
      { ...chain.license, limits: { seats: "25" } },
      { ...chain.license, meta: ["us"] },
      { ...chain.license, msv: 0 },
      { ...chain.license, cte: null },
      { ...chain.license, term: "fixed" },
      { ...chain.license, src: 42 },
      { ...chain.license, meta: undefined },
      { ...chain.license, iat: chain.license.exp + 1, nbf: chain.license.exp - DAY },
      { ...chain.license, nbf: chain.license.exp + 1 },
      { ...chain.license, features: ["nope"], iat: chain.license.exp + 1, nbf: chain.license.exp - DAY },
    ];
    for (const payload of cases) {
      expect(await codeOf(async () => verifyWith(await signPayload(chain, payload), chain))).toBe("malformed");
    }
    const otherKid = await signCompactJws(
      { typ: "license+jwt", kid: "iss_other", payload: { ...chain.license } },
      chain.issuer.privateKey,
    );
    expect(await codeOf(() => verifyWith(otherKid, chain))).toBe("malformed");
  });

  test("an integer outside the grammar of F 4.14 is malformed", async () => {
    const chain = await createChain();
    const payload = JSON.stringify(chain.license).replace(`"grace":${chain.license.grace}`, '"grace":1.0');
    const token = await signRawJws(
      `{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${ISSUER_SUB}"}`,
      payload,
      chain.issuer.privateKey,
    );
    expect(await codeOf(() => verifyWith(token, chain))).toBe("malformed");
  });

  test("more than 256 features, 64 limits, a 129 byte id, a cus_name over 200 bytes or a meta over 4 KiB or deeper than 2 is too_large", async () => {
    const chain = await createChain();
    const certificate = { ...chain.certificate, features: ["*"], limits: {} };
    const wide = { ...chain, certificate };
    const features = Array.from({ length: 257 }, (_, index) => `feature${index}`);
    const limits = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`limit${index}`, 1]));
    const cases: Partial<LicenseInput>[] = [
      { features },
      { limits },
      { sub: `lic_${"x".repeat(125)}` },
      { cus_name: "n".repeat(201) },
      { meta: { notes: "x".repeat(4_096) } },
      { meta: { a: { b: { c: 1 } } } },
      { meta: { a: [{ b: 1 }] } },
    ];
    for (const overrides of cases) {
      expect(await codeOfLicense(wide, overrides)).toBe("too_large");
    }
    expect((await verifyWith(await signLicenseOf(wide, { meta: { a: { b: [1, "x"] } } }), wide)).claims.meta).toEqual({
      a: { b: [1, "x"] },
    });
  });

  test("an aud of another product is wrong_audience", async () => {
    const chain = await createChain();
    expect(await codeOfLicense(chain, { aud: "prod_other" })).toBe("wrong_audience");
  });

  test("a mod different from the certificate is mode_mismatch", async () => {
    const chain = await createChain();
    expect(await codeOfLicense(chain, { mod: "test" })).toBe("mode_mismatch");
  });

  test("a feature or limit outside the certificate ceilings is issuer_ceiling_exceeded", async () => {
    const chain = await createChain();
    const { seats = 0, servers = 0 } = chain.certificate.limits;
    const cases: Partial<LicenseInput>[] = [
      { features: ["sso", "reports.export"] },
      { limits: { seats: seats + 1, servers: 1 } },
      { limits: { seats: 1 } },
      { limits: { servers } },
    ];
    for (const overrides of cases) {
      expect(await codeOfLicense(chain, overrides)).toBe("issuer_ceiling_exceeded");
    }
    const atCeiling = await signLicenseOf(chain, { limits: { seats, servers, unbounded: 9_007_199_254_740_991 } });
    expect((await verifyWith(atCeiling, chain)).claims.limits.unbounded).toBe(Number.MAX_SAFE_INTEGER);
    const anyFeature = { ...chain, certificate: { ...chain.certificate, features: ["*"] } };
    const later = await signLicenseOf(anyFeature, { features: ["added.later"] });
    expect((await verifyWith(later, anyFeature)).claims.features).toEqual(["added.later"]);
  });

  test("a lifetime over mdl, an exp after the certificate or the contract is issuer_ceiling_exceeded", async () => {
    const chain = await createChain();
    const { mdl, exp: certificateExp } = chain.certificate;
    const longLived = { ...chain, certificate: { ...chain.certificate, exp: NOW + 2 * mdl } };
    const iat = NOW - DAY;
    const atMdl = { iat, nbf: iat, exp: iat + mdl, cte: undefined };
    expect((await verifyWith(await signLicenseOf(longLived, atMdl), longLived)).claims.exp).toBe(iat + mdl);
    expect(await codeOfLicense(longLived, { ...atMdl, exp: iat + mdl + 1 })).toBe("issuer_ceiling_exceeded");
    expect(await codeOfLicense(chain, { exp: certificateExp + 1, cte: undefined, iat: certificateExp - DAY })).toBe(
      "issuer_ceiling_exceeded",
    );
    expect(await codeOfLicense(chain, { cte: chain.license.exp - 1 })).toBe("issuer_ceiling_exceeded");
    expect((await verifyWith(await signLicenseOf(chain, { cte: chain.license.exp }), chain)).claims.cte).toBe(
      chain.license.exp,
    );
  });

  test("a dev document living more than 30 days is issuer_ceiling_exceeded", async () => {
    const chain = await createChain("dev");
    const exp = NOW + DEV_DOCUMENT_MAX_LIFETIME_SECONDS;
    expect((await verifyWith(await signLicenseOf(chain, { exp }), chain)).claims.exp).toBe(exp);
    expect(await codeOfLicense(chain, { exp: exp + 1 })).toBe("issuer_ceiling_exceeded");
  });

  test("a cnf.jkt of another instance is instance_mismatch; without a configured instance it is not checked", async () => {
    const chain = await createChain();
    const otherJkt = chain.root.kid;
    expect(await codeOfLicense(chain, { cnf: { jkt: otherJkt } })).toBe("instance_mismatch");
    const anyInstance = { ...chain, config: { product: chain.config.product, roots: chain.config.roots } };
    const token = await signLicenseOf(anyInstance, { cnf: { jkt: otherJkt } });
    expect((await verifyWith(token, anyInstance)).claims.cnf.jkt).toBe(otherJkt);
  });

  test("now before nbf - 300 is not_yet_valid; the exact edge is accepted", async () => {
    const chain = await createChain();
    const nbf = NOW + 600;
    expect((await verifyWith(await signLicenseOf(chain, { nbf }), chain, nbf - 300)).claims.nbf).toBe(nbf);
    expect(await codeOfLicense(chain, { nbf }, nbf - 301)).toBe("not_yet_valid");
  });

  test("an src outside the grammar of F 5.3 is invalid_src", async () => {
    const chain = await createChain();
    for (const src of ["http://licenses.acme.com", "https://licenses.acme.com/", "https://acme.com?x=1"]) {
      expect(await codeOfLicense(chain, { src })).toBe("invalid_src");
    }
  });

  test("an src whose base path contains /v1/instance/ is invalid_src when verifying and when signing", async () => {
    const chain = await createChain();
    const sign = (src: string) => codeOf(() => signLicense({ ...chain.license, src }, chain.issuer.privateKey));
    for (const src of [
      "https://acme.com/v1/instance/x",
      "https://acme.com/v1/instance",
      "https://acme.com/a/v1/instance",
    ]) {
      expect(await codeOfLicense(chain, { src })).toBe("invalid_src");
      expect(await sign(src)).toBe("invalid_src");
    }
    for (const src of ["https://acme.com/v1", "https://acme.com/v1/instances", "https://acme.com/licensing"]) {
      expect(await codeOfLicense(chain, { src })).toBe("ok");
      expect(await sign(src)).toBe("ok");
    }
  });

  test("the first failing step of F 5.1 decides the code when several fail", async () => {
    const chain = await createChain();
    const everything = { aud: "prod_other", mod: "test" as const, features: ["*"], src: "ftp://x" };
    expect(await codeOfLicense(chain, everything)).toBe("wrong_audience");
    expect(await codeOfLicense(chain, { ...everything, aud: chain.license.aud })).toBe("mode_mismatch");
    const shapeAndCeiling = { features: ["*"], limits: { seats: 1 } };
    expect(await codeOfLicense(chain, shapeAndCeiling)).toBe("malformed");
    const ceilingAndDates = { limits: { seats: 1 }, nbf: NOW + DAY };
    expect(await codeOfLicense(chain, ceilingAndDates)).toBe("issuer_ceiling_exceeded");
    const datesAndInstance = { nbf: NOW + DAY, cnf: { jkt: chain.root.kid } };
    expect(await codeOfLicense(chain, datesAndInstance)).toBe("not_yet_valid");
    const instanceAndSrc = { cnf: { jkt: chain.root.kid }, src: "ftp://x" };
    expect(await codeOfLicense(chain, instanceAndSrc)).toBe("instance_mismatch");
    expect(await codeOfLicense(chain, { src: "ftp://x", meta: { a: { b: { c: 1 } } } })).toBe("invalid_src");
  });

  test("iat more than 300 seconds in the future is the clock_skew warning", async () => {
    const chain = await createChain();
    const atEdge = await signLicenseOf(chain, { iat: NOW + 300 });
    expect((await verifyWith(atEdge, chain)).warnings).toEqual([]);
    const ahead = await signLicenseOf(chain, { iat: NOW + 301 });
    expect((await verifyWith(ahead, chain)).warnings).toEqual(["clock_skew"]);
  });
});

describe("signing a license (F 4.3, 5.11)", () => {
  test("the signer never emits a license the verifier would reject for its shape", async () => {
    const chain = await createChain();
    const sign = (overrides: Partial<LicenseInput>) =>
      codeOf(() => signLicense({ ...chain.license, ...overrides }, chain.issuer.privateKey));
    expect(await sign({})).toBe("ok");
    const signed = await verifyWith(await signLicense(chain.license, chain.issuer.privateKey), chain);
    expect(signed.claims).toEqual(chain.license);
    expect(await sign({ features: ["*"] })).toBe("malformed");
    expect(await sign({ iat: chain.license.exp + 1 })).toBe("malformed");
    expect(await sign({ meta: undefined })).toBe("malformed");
    expect(await sign({ src: "http://acme.com" })).toBe("invalid_src");
    expect(await sign({ meta: { blob: "x".repeat(5000) } })).toBe("too_large");
  });

  test("an external signer gives a token with the same signing input that verifies like the seed it wraps", async () => {
    const chain = await createChain();
    const seed = decodeBase64url(chain.issuer.privateKey);
    const ed25519 = await crypto.subtle.importKey(
      "pkcs8",
      new Uint8Array([...ED25519_PKCS8_PREFIX, ...seed.subarray(32)]),
      { name: "Ed25519" },
      false,
      ["sign"],
    );
    const received: Uint8Array[] = [];
    const signer = async (message: Uint8Array) => {
      received.push(message);
      return {
        mldsa: await mldsa.sign(seed.subarray(0, 32), message),
        ed25519: new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, ed25519, new Uint8Array(message))),
      };
    };
    const external = await signLicense(chain.license, signer);
    const seeded = await signLicense(chain.license, chain.issuer.privateKey);
    expect(external.slice(0, external.lastIndexOf("."))).toBe(seeded.slice(0, seeded.lastIndexOf(".")));
    expect(received).toHaveLength(1);
    expect((await verifyWith(external, chain)).claims).toEqual(chain.license);
    expect((await verifyWith(seeded, chain)).claims).toEqual(chain.license);
  });
});
