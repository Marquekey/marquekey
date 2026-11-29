import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { GROUP_ORDER, verifyEd25519 } from "./composite.ts";
import { jwkSchema } from "./documents/types.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { decodePublicKey, encodePublicKey, publicKeyFromJwk, publicKeyToJwk, thumbprint } from "./keys.ts";
import { codeOf, generateKey, hex, scalarOf, withR, withScalar } from "./testing/helpers.ts";

function withEd25519Half(publicKey: Uint8Array, half: Uint8Array): Uint8Array {
  const out = new Uint8Array(publicKey);
  out.set(half, publicKey.length - 32);
  return out;
}

const RFC8032_TEST_1 = {
  publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  message: "",
  signature:
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
};
const RFC8032_TEST_2 = {
  publicKey: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
  message: "72",
  signature:
    "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
};

const TORSION_ENCODINGS = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000000000000000000000000080",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000080",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
];

const NON_CANONICAL_Y = [
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
];

describe("strict Ed25519 (F 4.1)", () => {
  test("accepts the RFC 8032 test vectors and signatures made at test time", async () => {
    for (const vector of [RFC8032_TEST_1, RFC8032_TEST_2]) {
      expect(await verifyEd25519(hex(vector.publicKey), hex(vector.signature), hex(vector.message))).toBe(true);
    }
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const message = utf8("marquekey");
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message));
    expect(signature.length).toBe(64);
    expect(await verifyEd25519(publicKey, signature, message)).toBe(true);
    expect(await verifyEd25519(publicKey, signature, utf8("marquekeY"))).toBe(false);
  });

  test("a non-canonical S (S + L) and S = L are rejected before the library", async () => {
    const publicKey = hex(RFC8032_TEST_1.publicKey);
    const signature = hex(RFC8032_TEST_1.signature);
    const message = hex(RFC8032_TEST_1.message);
    const malleated = withScalar(signature, scalarOf(signature) + GROUP_ORDER);
    expect(await verifyEd25519(publicKey, malleated, message)).toBe(false);
    expect(await verifyEd25519(publicKey, withScalar(signature, GROUP_ORDER), message)).toBe(false);
  });

  test("A and R with y >= p are rejected", async () => {
    const publicKey = hex(RFC8032_TEST_1.publicKey);
    const signature = hex(RFC8032_TEST_1.signature);
    const message = hex(RFC8032_TEST_1.message);
    for (const encoding of NON_CANONICAL_Y) {
      expect(await verifyEd25519(hex(encoding), signature, message)).toBe(false);
      expect(await verifyEd25519(publicKey, withR(signature, hex(encoding)), message)).toBe(false);
    }
  });

  test("a small-order key with a universal signature is rejected, for all ten torsion encodings of A and R", async () => {
    const message = utf8("any message at all");
    const identity = hex(TORSION_ENCODINGS[2] ?? "");
    const universal = new Uint8Array(64);
    universal.set(identity, 0);
    expect(await verifyEd25519(identity, universal, message)).toBe(false);
    const publicKey = hex(RFC8032_TEST_1.publicKey);
    const signature = hex(RFC8032_TEST_1.signature);
    for (const encoding of TORSION_ENCODINGS) {
      expect(await verifyEd25519(hex(encoding), universal, message)).toBe(false);
      expect(await verifyEd25519(publicKey, withR(signature, hex(encoding)), new Uint8Array())).toBe(false);
    }
  });

  test("keys and signatures of the wrong length never verify", async () => {
    const publicKey = hex(RFC8032_TEST_1.publicKey);
    const signature = hex(RFC8032_TEST_1.signature);
    expect(await verifyEd25519(publicKey.subarray(1), signature, new Uint8Array())).toBe(false);
    expect(await verifyEd25519(publicKey, signature.subarray(1), new Uint8Array())).toBe(false);
    expect(await verifyEd25519(publicKey, new Uint8Array([...signature, 0]), new Uint8Array())).toBe(false);
  });
});

describe("public keys to paste (F 4.5, PQ 6.6)", () => {
  test("mk_pub_<mode>_ round trips for every mode, with 2658 characters for live and test and 2657 for dev", async () => {
    const { publicKey } = await generateKey();
    for (const mode of ["test", "live", "dev"] as const) {
      const text = encodePublicKey(mode, publicKey);
      expect(text).toBe(`mk_pub_${mode}_${encodeBase64url(publicKey)}`);
      expect(text.length).toBe(mode === "dev" ? 2657 : 2658);
      expect(decodePublicKey(text)).toEqual({ mode, publicKey });
    }
  });

  test("a pasted key of 43 characters, one more or one less, or another prefix, padding or body is invalid config", async () => {
    const body = encodeBase64url((await generateKey()).publicKey);
    const ed25519Body = encodeBase64url(hex(RFC8032_TEST_1.publicKey));
    for (const text of [
      `mk_pub_live_${ed25519Body}`,
      `mk_pub_live_${body.slice(1)}`,
      `mk_pub_live_${body}A`,
      `mk_pub_live_${body}AA`,
      `mk_pub_live_${body.slice(0, -1)}`,
      `mk_pub_prod_${body}`,
      `MK_PUB_LIVE_${body}`,
      `mk_pub_live${body}`,
      `mk_pub_live_${body}=`,
      `mk_pub_live_${body.slice(0, -1)}+`,
      `mk_pub_live_${body.slice(0, -1)}B`,
      ` mk_pub_live_${body}`,
    ]) {
      expect(await codeOf(() => decodePublicKey(text))).toBe("invalid_config");
    }
  });

  test("a pasted key whose Ed25519 half fails the strict precheck (small order or y >= p) is invalid config", async () => {
    const { publicKey } = await generateKey();
    for (const encoding of [...TORSION_ENCODINGS, ...NON_CANONICAL_Y]) {
      const text = `mk_pub_live_${encodeBase64url(withEd25519Half(publicKey, hex(encoding)))}`;
      expect(await codeOf(() => decodePublicKey(text))).toBe("invalid_config");
    }
  });

  test("encoding a key of the wrong length is malformed", async () => {
    expect(await codeOf(() => encodePublicKey("live", new Uint8Array(32)))).toBe("malformed");
    expect(await codeOf(() => encodePublicKey("live", new Uint8Array(1985)))).toBe("malformed");
  });
});

describe("composite JWK and RFC 7638 thumbprint (PQ 6.5)", () => {
  test("the thumbprint is SHA-256 of alg, kty and pub in lexicographic order without spaces", async () => {
    const { publicKey } = await generateKey();
    const pub = encodeBase64url(publicKey);
    const expected = createHash("sha256")
      .update(`{"alg":"mldsa65-ed25519","kty":"AKP","pub":"${pub}"}`)
      .digest("base64url");
    expect(await thumbprint(publicKey)).toBe(expected);
    expect(expected.length).toBe(43);
    expect(publicKeyToJwk(publicKey)).toEqual({ kty: "AKP", alg: "mldsa65-ed25519", pub });
  });

  test("unknown JWK members are ignored and never change the thumbprint", async () => {
    const { publicKey } = await generateKey();
    const jwk = { ...publicKeyToJwk(publicKey), use: "sig", kid: "k1", ext: true };
    expect(await thumbprint(publicKeyFromJwk(jwk))).toBe(await thumbprint(publicKey));
  });

  test("a JWK with priv, d or seed, another kty or alg, or a pub of another length or encoding is malformed", async () => {
    const pub = encodeBase64url((await generateKey()).publicKey);
    const jwk = { kty: "AKP", alg: "mldsa65-ed25519", pub };
    for (const invalid of [
      { ...jwk, priv: pub },
      { ...jwk, d: pub },
      { ...jwk, seed: pub },
      { ...jwk, d: undefined },
      { ...jwk, kty: "OKP" },
      { ...jwk, alg: "EdDSA" },
      { ...jwk, alg: "ML-DSA-65-Ed25519" },
      { kty: "OKP", crv: "Ed25519", x: pub.slice(-43) },
      { ...jwk, pub: `${pub.slice(0, -1)}B` },
      { ...jwk, pub: `${pub}=` },
      { ...jwk, pub: pub.slice(1) },
      { ...jwk, pub: `${pub}AA` },
      { kty: "AKP", alg: "mldsa65-ed25519" },
      [jwk],
      "not a jwk",
      null,
    ]) {
      expect(await codeOf(() => publicKeyFromJwk(invalid))).toBe("malformed");
    }
    expect(await codeOf(() => publicKeyToJwk(new Uint8Array(1983)))).toBe("malformed");
    expect(decodeBase64url(pub).length).toBe(1984);
  });

  test("the JWK check accepts exactly what the jwk schema of /schemas accepts", async () => {
    const pub = encodeBase64url((await generateKey()).publicKey);
    const jwk = { kty: "AKP", alg: "mldsa65-ed25519", pub };
    for (const sample of [
      jwk,
      { ...jwk, use: "sig" },
      { ...jwk, priv: pub },
      { ...jwk, seed: pub },
      { ...jwk, d: pub },
      { ...jwk, kty: "OKP" },
      { ...jwk, alg: "EdDSA" },
      { ...jwk, pub: `${pub.slice(0, -1)}B` },
      { ...jwk, pub: 1 },
      [pub],
      null,
    ]) {
      const accepted = (await codeOf(() => publicKeyFromJwk(sample))) === "ok";
      expect({ sample, accepted }).toEqual({ sample, accepted: jwkSchema.safeParse(sample).success });
    }
  });
});
