import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { outcomeOf } from "../conformance/outcome.ts";
import type { CompositeInput, ConformanceVector } from "../conformance/types.ts";
import {
  assertMldsaRuntime,
  COMPOSITE_ALGORITHM,
  COMPOSITE_BYTES,
  COMPOSITE_LENGTHS,
  generateSigningKey,
  publicKeyOf,
  SIGNATURE_DOMAINS,
  type SignatureDomain,
  sign,
  verify,
} from "./composite.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { publicKeyFromJwk, publicKeyToJwk } from "./keys.ts";
import { nobleMldsa } from "./mldsa.browser.ts";
import * as webcrypto from "./mldsa.webcrypto.ts";
import { FormatError } from "./verifier-errors.ts";

const VECTORS_DIR = join(import.meta.dirname, "../vectors/v1");
const COMPOSITE_DIR = join(VECTORS_DIR, "composite");
const MLDSA_PUBLIC_KEY_BYTES = 1952;
const MLDSA_SIGNATURE_BYTES = 3309;

interface CompositeVector extends ConformanceVector {
  input: CompositeInput;
  expected: { result: string; code?: string };
}

async function compositeVectors(): Promise<CompositeVector[]> {
  const index = JSON.parse(await readFile(join(VECTORS_DIR, "index.json"), "utf8")) as {
    vectors: { file: string; kind: string }[];
  };
  return Promise.all(
    index.vectors
      .filter(({ kind }) => kind === "composite")
      .map(async ({ file }) => JSON.parse(await readFile(join(VECTORS_DIR, file), "utf8"))),
  );
}

async function compositeKeys(): Promise<{ name: string; seed: string; publicKey: string }[]> {
  return JSON.parse(await readFile(join(COMPOSITE_DIR, "keys.json"), "utf8")).keys;
}

function codeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "valid",
    (error: unknown) => (error instanceof FormatError ? { code: error.code, cause: error.cause } : error),
  );
}

function seedSigner(seed: string) {
  const bytes = decodeBase64url(seed);
  return async (message: Uint8Array) => {
    const ed25519 = await crypto.subtle.importKey(
      "pkcs8",
      new Uint8Array([
        0x30,
        0x2e,
        0x02,
        0x01,
        0x00,
        0x30,
        0x05,
        0x06,
        0x03,
        0x2b,
        0x65,
        0x70,
        0x04,
        0x22,
        0x04,
        0x20,
        ...bytes.subarray(32),
      ]),
      { name: "Ed25519" },
      false,
      ["sign"],
    );
    return {
      mldsa: await webcrypto.sign(bytes.subarray(0, 32), message),
      ed25519: new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, ed25519, new Uint8Array(message))),
    };
  };
}

describe("composite mldsa65-ed25519 signatures", () => {
  test("every composite vector gives its expected outcome", async () => {
    const vectors = await compositeVectors();
    expect(vectors.length).toBe(21);
    for (const vector of vectors) {
      expect({ id: vector.id, ...(await outcomeOf(vector)) }).toEqual({ id: vector.id, ...vector.expected });
    }
  });

  test("the vectors have a valid signature in each of the five domains", async () => {
    const domains = (await compositeVectors())
      .filter((vector) => vector.expected.result === "valid")
      .map((vector) => vector.input.domain)
      .sort();
    expect(domains).toEqual([...SIGNATURE_DOMAINS].sort());
  });

  test("the seeds of the vectors derive their public keys", async () => {
    for (const key of await compositeKeys()) {
      expect(await publicKeyOf(key.seed)).toBe(key.publicKey);
    }
  });

  test("a new key has the sizes of the scheme and signs what it verifies in every domain and no other", async () => {
    const key = await generateSigningKey();
    expect(COMPOSITE_BYTES).toEqual({ publicKey: 1984, seed: 64, signature: 3373 });
    expect([key.seed.length, key.publicKey.length]).toEqual([86, 2646]);
    expect(COMPOSITE_LENGTHS).toEqual({ publicKey: 2646, seed: 86, signature: 4498 });
    const message = utf8("message");
    for (const domain of SIGNATURE_DOMAINS) {
      const signature = await sign(key.seed, domain, message);
      expect(signature.length).toBe(4498);
      expect(await codeOf(verify(key.publicKey, domain, message, signature))).toBe("valid");
      for (const other of SIGNATURE_DOMAINS.filter((candidate) => candidate !== domain)) {
        expect(await codeOf(verify(key.publicKey, other, message, signature))).toEqual({
          code: "bad_signature",
          cause: undefined,
        });
      }
    }
  });

  test("two signatures of the same message differ and both verify", async () => {
    const key = await generateSigningKey();
    const first = await sign(key.seed, "jws:v1", utf8("same"));
    const second = await sign(key.seed, "jws:v1", utf8("same"));
    expect(first).not.toBe(second);
    expect(await codeOf(verify(key.publicKey, "jws:v1", utf8("same"), second))).toBe("valid");
  });

  test("an external signer receives the prefixed message and its parts make a composite signature", async () => {
    const key = await generateSigningKey();
    const received: Uint8Array[] = [];
    const signer = seedSigner(key.seed);
    const signature = await sign(
      async (message) => {
        received.push(message);
        return signer(message);
      },
      "key-proof:v1",
      new Uint8Array([1, 2, 3]),
    );
    expect(received).toEqual([new Uint8Array([...utf8(`${COMPOSITE_ALGORITHM}\nkey-proof:v1\n`), 1, 2, 3])]);
    expect(await codeOf(verify(key.publicKey, "key-proof:v1", new Uint8Array([1, 2, 3]), signature))).toBe("valid");
  });

  test("an external signer with a part of another length, an invalid seed or an unknown domain is invalid_config", async () => {
    const key = await generateSigningKey();
    const short = async () => ({ mldsa: new Uint8Array(MLDSA_SIGNATURE_BYTES - 1), ed25519: new Uint8Array(64) });
    const invalidConfig = { code: "invalid_config", cause: undefined };
    expect(await codeOf(sign(short, "jws:v1", utf8("m")))).toEqual(invalidConfig);
    expect(await codeOf(sign(key.seed.slice(1), "jws:v1", utf8("m")))).toEqual(invalidConfig);
    expect(await codeOf(sign(`${key.seed.slice(0, 85)}!`, "jws:v1", utf8("m")))).toEqual(invalidConfig);
    expect(await codeOf(publicKeyOf("AAAA"))).toEqual(invalidConfig);
    expect(await codeOf(sign(key.seed, "jws:v2" as SignatureDomain, utf8("m")))).toEqual(invalidConfig);
    expect(await codeOf(verify(key.publicKey, "jws:v2" as SignatureDomain, utf8("m"), "A"))).toEqual(invalidConfig);
  });

  test("a key or a signature of another length is malformed, given as text or as bytes", async () => {
    const key = await generateSigningKey();
    const signature = await sign(key.seed, "jws:v1", utf8("m"));
    const malformed = { code: "malformed", cause: undefined };
    expect(await codeOf(verify(key.publicKey, "jws:v1", utf8("m"), signature.slice(1)))).toEqual(malformed);
    expect(await codeOf(verify(key.publicKey.slice(1), "jws:v1", utf8("m"), signature))).toEqual(malformed);
    expect(await codeOf(verify(new Uint8Array(1983), "jws:v1", utf8("m"), signature))).toEqual(malformed);
    expect(await codeOf(verify(key.publicKey, "jws:v1", utf8("m"), new Uint8Array(3374)))).toEqual(malformed);
    expect(await codeOf(verify(decodeBase64url(key.publicKey), "jws:v1", utf8("m"), decodeBase64url(signature)))).toBe(
      "valid",
    );
  });

  test("both parts are always verified, whichever fails first (6.2, rule 3)", async () => {
    const key = await generateSigningKey();
    const message = utf8("m");
    const signature = decodeBase64url(await sign(key.seed, "jws:v1", message));
    const other = decodeBase64url(await sign(key.seed, "jws:v1", utf8("other")));
    const badMldsa = new Uint8Array([
      ...other.subarray(0, MLDSA_SIGNATURE_BYTES),
      ...signature.subarray(MLDSA_SIGNATURE_BYTES),
    ]);
    const badEd25519 = new Uint8Array([
      ...signature.subarray(0, MLDSA_SIGNATURE_BYTES),
      ...other.subarray(MLDSA_SIGNATURE_BYTES),
    ]);
    const original = crypto.subtle.verify;
    for (const tampered of [badMldsa, badEd25519]) {
      const algorithms: string[] = [];
      crypto.subtle.verify = (...args: Parameters<SubtleCrypto["verify"]>) => {
        algorithms.push((args[0] as { name: string }).name);
        return original.apply(crypto.subtle, args);
      };
      try {
        expect(await codeOf(verify(key.publicKey, "jws:v1", message, tampered))).toEqual({
          code: "bad_signature",
          cause: undefined,
        });
      } finally {
        crypto.subtle.verify = original;
      }
      expect(algorithms.sort()).toEqual(["Ed25519", "ML-DSA-65"]);
    }
  });

  test("the composite JWK has kty AKP, the algorithm and pub, and rejects private members and other shapes", async () => {
    const key = await generateSigningKey();
    const jwk = publicKeyToJwk(decodeBase64url(key.publicKey));
    expect(jwk).toEqual({ kty: "AKP", alg: "mldsa65-ed25519", pub: key.publicKey });
    expect(encodeBase64url(publicKeyFromJwk({ ...jwk, extra: 1 }))).toBe(key.publicKey);
    for (const invalid of [
      { ...jwk, priv: "x" },
      { ...jwk, d: "x" },
      { ...jwk, seed: "x" },
      { ...jwk, kty: "OKP" },
      { ...jwk, alg: "EdDSA" },
      { ...jwk, pub: key.publicKey.slice(1) },
      { kty: "OKP", crv: "Ed25519", x: key.publicKey.slice(-43) },
      null,
      [],
    ]) {
      expect(await codeOf(Promise.resolve().then(() => publicKeyFromJwk(invalid)))).toEqual({
        code: "malformed",
        cause: undefined,
      });
    }
  });
});

describe("ML-DSA-65 runtime detection (6.12)", () => {
  test("this runtime has ML-DSA-65 in WebCrypto", async () => {
    expect(await webcrypto.isAvailable()).toBe(true);
    await assertMldsaRuntime();
  });

  test("a WebCrypto without ML-DSA-65 is invalid_config with runtime_without_mldsa", async () => {
    const withoutMldsa = {
      importKey: () => Promise.reject(new DOMException("Unrecognized algorithm name", "NotSupportedError")),
    } as unknown as SubtleCrypto;
    expect(await webcrypto.isAvailable(withoutMldsa)).toBe(false);
    expect(await codeOf(assertMldsaRuntime(() => webcrypto.isAvailable(withoutMldsa)))).toEqual({
      code: "invalid_config",
      cause: "runtime_without_mldsa",
    });
  });
});

describe("the noble adapter of the browser variant agrees with WebCrypto (S8)", () => {
  test("same public keys from the seeds, and each verifies what the other signs", async () => {
    for (const key of await compositeKeys()) {
      const seed = decodeBase64url(key.seed).subarray(0, 32);
      const expected = decodeBase64url(key.publicKey).subarray(0, MLDSA_PUBLIC_KEY_BYTES);
      expect(await nobleMldsa.publicKeyOf(seed)).toEqual(expected);
      expect(await webcrypto.publicKeyOf(seed)).toEqual(expected);
      const message = utf8("cross");
      expect(await webcrypto.verify(expected, await nobleMldsa.sign(seed, message), message)).toBe(true);
      expect(await nobleMldsa.verify(expected, await webcrypto.sign(seed, message), message)).toBe(true);
    }
  });

  test("the ML-DSA-65 half of every vector gets the same verdict from both", async () => {
    for (const vector of await compositeVectors()) {
      const { jwk, signature, domain, message } = vector.input as CompositeInput & { jwk: { pub?: string } };
      const publicKey = decodeBase64url(jwk.pub ?? "").subarray(0, MLDSA_PUBLIC_KEY_BYTES);
      const signed = new Uint8Array([...utf8(`${COMPOSITE_ALGORITHM}\n${domain}\n`), ...decodeBase64url(message)]);
      const part = decodeBase64url(signature).subarray(0, MLDSA_SIGNATURE_BYTES);
      expect([vector.id, await nobleMldsa.verify(publicKey, part, signed)]).toEqual([
        vector.id,
        await webcrypto.verify(publicKey, part, signed),
      ]);
    }
  });
});
