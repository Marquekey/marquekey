import { describe, expect, test } from "bun:test";
import { jwkSchema } from "./documents/types.ts";
import { encodeBase64url, utf8 } from "./encoding.ts";
import {
  decodePublicKey,
  encodePublicKey,
  GROUP_ORDER,
  publicKeyFromJwk,
  publicKeyToJwk,
  signEd25519,
  thumbprint,
  verifyEd25519,
} from "./keys.ts";
import { codeOf, generateKey, hex, scalarOf, withR, withScalar } from "./testing/helpers.ts";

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
    const { privateKey, publicKey } = await generateKey();
    const message = utf8("marquekey");
    const signature = await signEd25519(privateKey, message);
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

describe("public keys to paste (F 4.5)", () => {
  test("mk_pub_<mode>_ round trips for every mode", async () => {
    const { publicKey } = await generateKey();
    for (const mode of ["test", "live", "dev"] as const) {
      const text = encodePublicKey(mode, publicKey);
      expect(text).toBe(`mk_pub_${mode}_${encodeBase64url(publicKey)}`);
      expect(decodePublicKey(text)).toEqual({ mode, publicKey });
    }
  });

  test("a pasted key with another prefix, length, padding or non-canonical body is invalid config", async () => {
    const body = encodeBase64url((await generateKey()).publicKey);
    for (const text of [
      `mk_pub_prod_${body}`,
      `MK_PUB_LIVE_${body}`,
      `mk_pub_live${body}`,
      `mk_pub_live_${body.slice(1)}`,
      `mk_pub_live_${body}A`,
      `mk_pub_live_${body}=`,
      `mk_pub_live_${body.slice(0, 42)}+`,
      ` mk_pub_live_${body}`,
      `mk_pub_live_${encodeBase64url(new Uint8Array(32)).slice(0, 42)}B`,
    ]) {
      expect(await codeOf(() => decodePublicKey(text))).toBe("invalid_config");
    }
  });

  test("a pasted key that fails the strict precheck (small order or y >= p) is invalid config", async () => {
    for (const encoding of [...TORSION_ENCODINGS, ...NON_CANONICAL_Y]) {
      const text = `mk_pub_live_${encodeBase64url(hex(encoding))}`;
      expect(await codeOf(() => decodePublicKey(text))).toBe("invalid_config");
    }
  });

  test("encoding a key of the wrong length is malformed", async () => {
    expect(await codeOf(() => encodePublicKey("live", new Uint8Array(33)))).toBe("malformed");
  });
});

describe("JWK and RFC 7638 thumbprint (F 4.2)", () => {
  const RFC8037_X = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
  const RFC8037_THUMBPRINT = "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k";

  test("the thumbprint matches the Ed25519 example of RFC 8037, appendix A.3", async () => {
    const publicKey = publicKeyFromJwk({ kty: "OKP", crv: "Ed25519", x: RFC8037_X });
    expect(await thumbprint(publicKey)).toBe(RFC8037_THUMBPRINT);
    expect(publicKeyToJwk(publicKey)).toEqual({ kty: "OKP", crv: "Ed25519", x: RFC8037_X });
  });

  test("unknown JWK members are ignored and never change the thumbprint", async () => {
    const jwk = { kty: "OKP", crv: "Ed25519", x: RFC8037_X, alg: "EdDSA", use: "sig", kid: "k1", ext: true };
    expect(await thumbprint(publicKeyFromJwk(jwk))).toBe(RFC8037_THUMBPRINT);
  });

  test("a JWK with d, another kty or crv, or a non-canonical x is malformed", async () => {
    const x = encodeBase64url((await generateKey()).publicKey);
    for (const jwk of [
      { kty: "OKP", crv: "Ed25519", x, d: x },
      { kty: "OKP", crv: "Ed25519", x, d: undefined },
      { kty: "RSA", crv: "Ed25519", x },
      { kty: "OKP", crv: "X25519", x },
      { kty: "OKP", crv: "Ed25519", x: `${x.slice(0, 42)}B` },
      { kty: "OKP", crv: "Ed25519", x: `${x}=` },
      { kty: "OKP", crv: "Ed25519", x: x.slice(1) },
      { kty: "OKP", crv: "Ed25519" },
      [{ kty: "OKP", crv: "Ed25519", x }],
      "not a jwk",
      null,
    ]) {
      expect(await codeOf(() => publicKeyFromJwk(jwk))).toBe("malformed");
    }
    expect(await codeOf(() => publicKeyToJwk(new Uint8Array(31)))).toBe("malformed");
  });

  test("the JWK check accepts exactly what the jwk schema of /schemas accepts", async () => {
    const x = encodeBase64url((await generateKey()).publicKey);
    for (const jwk of [
      { kty: "OKP", crv: "Ed25519", x },
      { kty: "OKP", crv: "Ed25519", x, alg: "EdDSA" },
      { kty: "OKP", crv: "Ed25519", x, d: x },
      { kty: "OKP", crv: "X25519", x },
      { kty: "OKP", crv: "Ed25519", x: `${x.slice(0, 42)}B` },
      { kty: "OKP", crv: "Ed25519", x: 1 },
      [x],
      null,
    ]) {
      const accepted = (await codeOf(() => publicKeyFromJwk(jwk))) === "ok";
      expect({ jwk, accepted }).toEqual({ jwk, accepted: jwkSchema.safeParse(jwk).success });
    }
  });
});
