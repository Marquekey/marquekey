import { describe, expect, test } from "bun:test";
import { verifyCertificate } from "./certificate.ts";
import { resolveVerifierConfig } from "./config.ts";
import { signCompactJws } from "./jws.ts";
import { encodePublicKey } from "./keys.ts";
import { createChain, DAY, NOW, PRODUCT, signCertificateOf, signRawJws } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

const LICENSE_CAPABILITY = "license.issue";

async function encodedRoot(mode: "test" | "live" | "dev"): Promise<string> {
  return encodePublicKey(mode, (await generateKey()).publicKey);
}

async function verifyWith(token: string, chain: Awaited<ReturnType<typeof createChain>>, now = NOW) {
  const config = await resolveVerifierConfig(chain.config);
  return verifyCertificate(token, { config, capability: LICENSE_CAPABILITY, now });
}

describe("verifier configuration (F 4.5)", () => {
  test("empty roots, mixed modes, a dev key in roots and more than 8 roots are invalid_config", async () => {
    const live = await encodedRoot("live");
    const test = await encodedRoot("test");
    const dev = await encodedRoot("dev");
    const nine = await Promise.all(Array.from({ length: 9 }, () => encodedRoot("live")));
    for (const roots of [[], [live, test], [dev], [live, dev], nine]) {
      expect(await codeOf(() => resolveVerifierConfig({ product: PRODUCT, roots }))).toBe("invalid_config");
    }
    const eight = nine.slice(0, 8);
    expect((await resolveVerifierConfig({ product: PRODUCT, roots: eight })).roots).toHaveLength(8);
  });

  test("the devRoot does not count toward the 8 roots", async () => {
    const eight = await Promise.all(Array.from({ length: 8 }, () => encodedRoot("live")));
    const config = await resolveVerifierConfig({ product: PRODUCT, roots: eight, devRoot: await encodedRoot("dev") });
    expect(config.roots).toHaveLength(9);
  });

  test("a devRoot that is not mk_pub_dev_, or reuses a configured root, is invalid_config", async () => {
    const generated = await generateKey();
    const live = encodePublicKey("live", generated.publicKey);
    for (const devRoot of [await encodedRoot("live"), encodePublicKey("dev", generated.publicKey), "mk_pub_dev_x"]) {
      expect(await codeOf(() => resolveVerifierConfig({ product: PRODUCT, roots: [live], devRoot }))).toBe(
        "invalid_config",
      );
    }
    const config = await resolveVerifierConfig({ product: PRODUCT, roots: [live], devRoot: await encodedRoot("dev") });
    expect(config.mode).toBe("live");
    expect(config.roots.map((root) => root.mode)).toEqual(["live", "dev"]);
  });

  test("a product outside the id grammar or an instance that is not a thumbprint is invalid_config", async () => {
    const roots = [await encodedRoot("test")];
    expect(await codeOf(() => resolveVerifierConfig({ product: "prod 1", roots }))).toBe("invalid_config");
    expect(await codeOf(() => resolveVerifierConfig({ product: PRODUCT, roots, instance: "inst_1" }))).toBe(
      "invalid_config",
    );
  });
});

describe("issuer certificate (F 4.4 and 5.1 step 3)", () => {
  test("a certificate signed by a configured root verifies and returns its claims and issuer key", async () => {
    const chain = await createChain();
    const verified = await verifyWith(await signCertificateOf(chain), chain);
    expect(verified.claims).toEqual(chain.certificate);
    expect(verified.publicKey).toEqual(chain.issuer.publicKey);
    expect(verified.warnings).toEqual([]);
  });

  test("unknown capabilities in cap are accepted and ignored (decision 2026-10-28)", async () => {
    const chain = await createChain();
    const token = await signCertificateOf(chain, { cap: ["future.capability", "license.issue"] });
    expect((await verifyWith(token, chain)).claims.cap).toEqual(["future.capability", "license.issue"]);
  });

  test("a certificate from a root that is not configured is unknown_root", async () => {
    const chain = await createChain();
    const stranger = await createChain();
    expect(await codeOf(async () => verifyWith(await signCertificateOf(stranger), chain))).toBe("unknown_root");
  });

  test("with no matching root, an unverified mod of the other mode is mode_mismatch and dev is unknown_root", async () => {
    const chain = await createChain();
    const testChain = await createChain("test");
    expect(await codeOf(async () => verifyWith(await signCertificateOf(testChain), chain))).toBe("mode_mismatch");
    const devChain = await createChain("dev");
    expect(await codeOf(async () => verifyWith(await signCertificateOf(devChain), chain))).toBe("unknown_root");
    const garbled = await signCompactJws(
      { typ: "issuer+jwt", kid: chain.root.kid, payload: { ...chain.certificate, mod: "staging" } },
      chain.root.privateKey,
    );
    const strangerSigned = await signCompactJws(
      { typ: "issuer+jwt", kid: testChain.root.kid, payload: { mod: "staging" } },
      testChain.root.privateKey,
    );
    expect(await codeOf(() => verifyWith(strangerSigned, chain))).toBe("unknown_root");
    expect(await codeOf(() => verifyWith(garbled, chain))).toBe("malformed");
  });

  test("a dev certificate verifies only with its devRoot, and a live mod signed by the devRoot is mode_mismatch", async () => {
    const chain = await createChain("dev");
    expect((await verifyWith(await signCertificateOf(chain), chain)).claims.mod).toBe("dev");
    expect(await codeOf(async () => verifyWith(await signCertificateOf(chain, { mod: "live" }), chain))).toBe(
      "mode_mismatch",
    );
    const withoutDevRoot = { ...chain, config: { product: PRODUCT, roots: chain.config.roots } };
    expect(await codeOf(async () => verifyWith(await signCertificateOf(chain), withoutDevRoot))).toBe("unknown_root");
  });

  test("a certificate altered after signing is bad_signature", async () => {
    const chain = await createChain();
    const [header, , signature] = (await signCertificateOf(chain)).split(".");
    const forged = (await signCertificateOf(chain, { features: ["*"] })).split(".")[1];
    expect(await codeOf(() => verifyWith(`${header}.${forged}.${signature}`, chain))).toBe("bad_signature");
  });

  test("an envelope with crit, another alg or another typ is rejected with the code of F 4.1", async () => {
    const chain = await createChain();
    const payload = JSON.stringify(chain.certificate);
    const kid = chain.root.kid;
    const cases: [string, string][] = [
      [`{"alg":"mldsa65-ed25519","typ":"issuer+jwt","kid":"${kid}","crit":["exp"]}`, "crit_present"],
      [`{"alg":"ES256","typ":"issuer+jwt","kid":"${kid}"}`, "unsupported_alg"],
      [`{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${kid}"}`, "typ_mismatch"],
    ];
    for (const [header, code] of cases) {
      expect(
        await codeOf(async () => verifyWith(await signRawJws(header, payload, chain.root.privateKey), chain)),
      ).toBe(code);
    }
  });

  test("iss distinct from kid, a missing claim, a private JWK or a repeated capability is malformed", async () => {
    const chain = await createChain();
    const other = await createChain();
    const sign = (payload: Record<string, unknown>) =>
      signCompactJws({ typ: "issuer+jwt", kid: chain.root.kid, payload }, chain.root.privateKey);
    const cases: Record<string, unknown>[] = [
      { ...chain.certificate, iss: other.root.kid },
      { ...chain.certificate, sub: undefined },
      { ...chain.certificate, cnf: undefined },
      { ...chain.certificate, mdl: "400" },
      { ...chain.certificate, cnf: { jwk: { ...chain.certificate.cnf.jwk, priv: chain.certificate.cnf.jwk.pub } } },
      { ...chain.certificate, cap: ["license.issue", "license.issue"] },
      { ...chain.certificate, features: ["*", "sso"] },
      { ...chain.certificate, iat: chain.certificate.exp + 1 },
      { ...chain.certificate, nbf: chain.certificate.exp + 1 },
      { ...chain.certificate, iat: chain.certificate.exp + 1, cap: ["brand.sign"] },
    ];
    for (const payload of cases) {
      expect(await codeOf(async () => verifyWith(await sign(payload), chain))).toBe("malformed");
    }
  });

  test("a sub outside the issuer id grammar (prefix and ULID) is malformed, so every certificate can be revoked", async () => {
    const chain = await createChain();
    for (const sub of [
      "iss_01JB7Q2M4X",
      "prod_01JB7P9K2A",
      "ISS_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
      "iss_81JB7Q2M4X8Z3D5F6G7H8J9K0M",
    ]) {
      expect(await codeOf(async () => verifyWith(await signCertificateOf(chain, { sub }), chain))).toBe("malformed");
    }
  });

  test("an aud of another product is wrong_audience", async () => {
    const chain = await createChain();
    const token = await signCertificateOf(chain, { aud: "prod_other" });
    expect(await codeOf(() => verifyWith(token, chain))).toBe("wrong_audience");
  });

  test("a certificate without the capability of the leaf is issuer_capability_missing", async () => {
    const chain = await createChain();
    const token = await signCertificateOf(chain, { cap: ["brand.sign", "report.sign"] });
    expect(await codeOf(() => verifyWith(token, chain))).toBe("issuer_capability_missing");
  });

  test("more than 256 ceiling features or 16 capabilities, a key over 128 bytes or a name over 200 is too_large", async () => {
    const chain = await createChain();
    const features = Array.from({ length: 257 }, (_, index) => `feature${index}`);
    const cap = Array.from({ length: 17 }, (_, index) => `cap${index}`);
    const name = "n".repeat(201);
    for (const overrides of [{ features }, { cap }, { limits: { [`k${"x".repeat(128)}`]: 1 } }, { name }]) {
      expect(await codeOf(async () => verifyWith(await signCertificateOf(chain, overrides), chain))).toBe("too_large");
    }
  });

  test("nbf more than 300 seconds in the future is not_yet_valid; exactly 300 is accepted", async () => {
    const chain = await createChain();
    const token = await signCertificateOf(chain, { iat: NOW, nbf: NOW + 300 });
    expect((await verifyWith(token, chain)).claims.nbf).toBe(NOW + 300);
    expect(await codeOf(() => verifyWith(token, chain, NOW - 1))).toBe("not_yet_valid");
  });

  test("iat more than 300 seconds in the future is the clock_skew warning, not an error", async () => {
    const chain = await createChain();
    const atEdge = await signCertificateOf(chain, { iat: NOW + 300, nbf: NOW - DAY });
    expect((await verifyWith(atEdge, chain)).warnings).toEqual([]);
    const ahead = await signCertificateOf(chain, { iat: NOW + 301, nbf: NOW - DAY });
    expect((await verifyWith(ahead, chain)).warnings).toEqual(["clock_skew"]);
  });
});

test("signCertificate re-reads its output and refuses a sub that is not an IssuerId, like the Go signer", async () => {
  const chain = await createChain();
  expect(await codeOf(() => signCertificateOf(chain, { sub: "issuer" }))).toBe("malformed");
});
