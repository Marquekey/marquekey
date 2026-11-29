import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import type { CompositeInput } from "../conformance/types.ts";
import {
  COMPOSITE_ALGORITHM,
  type CompositeJwk,
  GROUP_ORDER,
  SIGNATURE_DOMAINS,
  type SignatureDomain,
} from "../src/composite.ts";
import { encodeBase64url, utf8 } from "../src/encoding.ts";
import { publicKeyToJwk } from "../src/keys.ts";
import {
  ENCODINGS,
  forgeWithR,
  holdsWithoutCofactor,
  scalarOf,
  universalSignature,
  withScalar,
} from "./vectors.ed25519.ts";
import { compareText, PKCS8_ED25519_PREFIX, seedOf } from "./vectors.keys.ts";
import type { ErrorExpected } from "./vectors.model.ts";

const COMPOSITE_DIR = "composite";

interface CompositeKey {
  name: string;
  mldsaSeed: Uint8Array;
  ed25519Seed: Uint8Array;
  mldsaSecretKey: Uint8Array;
  ed25519PrivateKey: CryptoKey;
  mldsaPublicKey: Uint8Array;
  ed25519PublicKey: Uint8Array;
}

export interface CompositeVector {
  id: string;
  kind: "composite";
  description: string;
  fabricated?: true;
  recipe?: string;
  input: CompositeInput;
  expected: { result: "valid" } | ErrorExpected;
}

interface Parts {
  mldsa: Uint8Array;
  ed25519: Uint8Array;
}

const MESSAGES: Record<SignatureDomain, Uint8Array> = {
  "jws:v1": utf8("eyJhbGciOiJtbGRzYTY1LWVkMjU1MTkiLCJ0eXAiOiJsaWNlbnNlK2p3dCJ9.eyJzdWIiOiJsaWNfdmVjdG9ycyJ9"),
  "instance-request:v1": utf8("MK-SIG1\nPOST\n/v1/instance/refresh\nlic_vectors\n"),
  "relay-batch:v1": utf8("MK-RELAY1\nrelay_vectors\n1\n"),
  "root-file:v1": utf8('{"kind":"marquekey-root","mode":"live"}'),
  "key-proof:v1": new Uint8Array(32).map((_, index) => (index * 37 + 11) & 0xff),
};

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function signedMessage(domain: string, message: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat(utf8(`${COMPOSITE_ALGORITHM}\n${domain}\n`), message);
}

async function deriveKey(name: string): Promise<CompositeKey> {
  const mldsaSeed = await seedOf(`${COMPOSITE_DIR}/${name}/mldsa65`);
  const ed25519Seed = await seedOf(`${COMPOSITE_DIR}/${name}/ed25519`);
  const { publicKey: mldsaPublicKey, secretKey: mldsaSecretKey } = ml_dsa65.keygen(mldsaSeed);
  const ed25519PrivateKey = await crypto.subtle.importKey(
    "pkcs8",
    new Uint8Array([...PKCS8_ED25519_PREFIX, ...ed25519Seed]),
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  const { x = "" } = await crypto.subtle.exportKey("jwk", ed25519PrivateKey);
  const ed25519PublicKey = new Uint8Array(Buffer.from(x, "base64url"));
  return { name, mldsaSeed, ed25519Seed, mldsaSecretKey, ed25519PrivateKey, mldsaPublicKey, ed25519PublicKey };
}

function publicKeyOf(key: CompositeKey, ed25519PublicKey = key.ed25519PublicKey): Uint8Array {
  return concat(key.mldsaPublicKey, ed25519PublicKey);
}

async function signParts(key: CompositeKey, domain: string, message: Uint8Array, context?: Uint8Array): Promise<Parts> {
  const bytes = signedMessage(domain, message);
  const mldsa = ml_dsa65.sign(bytes, key.mldsaSecretKey, {
    extraEntropy: false,
    ...(context === undefined ? {} : { context }),
  });
  const ed25519 = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.ed25519PrivateKey, bytes));
  return { mldsa, ed25519 };
}

function input(
  publicKey: Uint8Array,
  domain: SignatureDomain,
  message: Uint8Array,
  signature: Uint8Array,
  overrides: Partial<CompositeInput> = {},
): CompositeInput {
  return {
    alg: COMPOSITE_ALGORITHM,
    jwk: publicKeyToJwk(publicKey) satisfies CompositeJwk,
    domain,
    message: encodeBase64url(message),
    signature: encodeBase64url(signature),
    ...overrides,
  };
}

function error(code: string): ErrorExpected {
  return { result: "error", code };
}

function assertHolds(condition: boolean, id: string): void {
  if (!condition) {
    throw new Error(`vectors: ${id} does not hold its construction`);
  }
}

async function buildCompositeVectors(): Promise<{ keys: CompositeKey[]; vectors: CompositeVector[] }> {
  const signer = await deriveKey("signer");
  const other = await deriveKey("other");
  const publicKey = publicKeyOf(signer);
  const jwsMessage = MESSAGES["jws:v1"];
  const otherMessage = utf8("another message");
  const valid = await signParts(signer, "jws:v1", jwsMessage);
  const validSignature = concat(valid.mldsa, valid.ed25519);
  const ofOtherMessage = await signParts(signer, "jws:v1", otherMessage);
  const vectors: CompositeVector[] = [];

  for (const domain of SIGNATURE_DOMAINS) {
    const parts = await signParts(signer, domain, MESSAGES[domain]);
    vectors.push({
      id: `${COMPOSITE_DIR}/valid-${domain.replace(":", "-")}`,
      kind: "composite",
      description: `Valid signature in the domain ${domain}`,
      input: input(publicKey, domain, MESSAGES[domain], concat(parts.mldsa, parts.ed25519)),
      expected: { result: "valid" },
    });
  }

  const smallOrderMessage = signedMessage("jws:v1", jwsMessage);
  const rSmallOrder = await forgeWithR({
    seed: signer.ed25519Seed,
    publicKey: signer.ed25519PublicKey,
    r: ENCODINGS.identity,
    message: smallOrderMessage,
  });
  assertHolds(await holdsWithoutCofactor(signer.ed25519PublicKey, rSmallOrder, smallOrderMessage), "r-small-order");
  const sPlusL = withScalar(valid.ed25519, scalarOf(valid.ed25519) + GROUP_ORDER);
  assertHolds(await holdsWithoutCofactor(signer.ed25519PublicKey, sPlusL, smallOrderMessage), "s-plus-l");

  const fabricated: Omit<CompositeVector, "kind" | "fabricated">[] = [
    {
      id: `${COMPOSITE_DIR}/only-mldsa-valid`,
      description: "The ML-DSA-65 part is valid and the Ed25519 part signs another message",
      recipe: "ML-DSA-65 part over the message, Ed25519 part over another message in the same domain",
      input: input(publicKey, "jws:v1", jwsMessage, concat(valid.mldsa, ofOtherMessage.ed25519)),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/only-ed25519-valid`,
      description: "The Ed25519 part is valid and the ML-DSA-65 part signs another message",
      recipe: "ML-DSA-65 part over another message in the same domain, Ed25519 part over the message",
      input: input(publicKey, "jws:v1", jwsMessage, concat(ofOtherMessage.mldsa, valid.ed25519)),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/parts-swapped`,
      description: "The parts of the signatures of two messages are swapped",
      recipe:
        "Signatures A and B of two messages; the vector carries the ML-DSA-65 part of B and the Ed25519 part of A, verified against message B",
      input: input(publicKey, "jws:v1", otherMessage, concat(ofOtherMessage.mldsa, valid.ed25519)),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/other-domain`,
      description: "A signature in jws:v1 presented in instance-request:v1",
      recipe: "Valid signature in jws:v1, verified in instance-request:v1 with the same message",
      input: input(publicKey, "instance-request:v1", jwsMessage, validSignature),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/signature-3372-bytes`,
      description: "Signature one byte short",
      recipe: "Valid signature without its last byte",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature.subarray(0, validSignature.length - 1)),
      expected: error("malformed"),
    },
    {
      id: `${COMPOSITE_DIR}/signature-3374-bytes`,
      description: "Signature one byte long",
      recipe: "Valid signature followed by a zero byte",
      input: input(publicKey, "jws:v1", jwsMessage, concat(validSignature, new Uint8Array(1))),
      expected: error("malformed"),
    },
    {
      id: `${COMPOSITE_DIR}/public-key-1983-bytes`,
      description: "Public key one byte short",
      recipe: "The pub member of the JWK carries the public key without its last byte",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature, {
        jwk: {
          kty: "AKP",
          alg: COMPOSITE_ALGORITHM,
          pub: encodeBase64url(publicKey.subarray(0, publicKey.length - 1)),
        },
      }),
      expected: error("malformed"),
    },
    {
      id: `${COMPOSITE_DIR}/ed25519-a-small-order-universal`,
      description: "The Ed25519 half of the key is the identity point and its signature is the universal one",
      recipe:
        "Ed25519 half of the key x = 0100..00 (identity), Ed25519 part R = identity and S = 0, valid for any message without the small order check; the ML-DSA-65 part is valid",
      input: input(
        publicKeyOf(signer, ENCODINGS.identity),
        "jws:v1",
        jwsMessage,
        concat(valid.mldsa, universalSignature()),
      ),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/ed25519-r-small-order`,
      description: "The Ed25519 part has R at the identity point and S = k * a",
      recipe:
        "R = 0100..00 (identity), k = SHA-512(R || A || M) mod L over the prefixed message, S = k * a mod L with the signer secret scalar; the cofactorless equation holds; the ML-DSA-65 part is valid",
      input: input(publicKey, "jws:v1", jwsMessage, concat(valid.mldsa, rSmallOrder)),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/ed25519-s-plus-l`,
      description: "The Ed25519 part has S replaced by S + L",
      recipe:
        "Valid Ed25519 part with S replaced by S + L (little-endian); the equation holds, only the S < L check rejects it; the ML-DSA-65 part is valid",
      input: input(publicKey, "jws:v1", jwsMessage, concat(valid.mldsa, sPlusL)),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/mldsa-context-is-domain`,
      description:
        "The ML-DSA-65 part was signed with the domain as its FIPS 204 context instead of the prefixed message",
      recipe: "ML-DSA-65 part over the prefixed message with context = UTF-8(domain); the Ed25519 part is valid",
      input: input(
        publicKey,
        "jws:v1",
        jwsMessage,
        concat((await signParts(signer, "jws:v1", jwsMessage, utf8("jws:v1"))).mldsa, valid.ed25519),
      ),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/other-key`,
      description: "A valid signature verified with the key of another signer",
      recipe: "Valid signature of the signer key, verified with the other key",
      input: input(publicKeyOf(other), "jws:v1", jwsMessage, validSignature),
      expected: error("bad_signature"),
    },
    {
      id: `${COMPOSITE_DIR}/jwk-kty-okp`,
      description: "The key is an Ed25519 JWK",
      recipe: "JWK { kty: OKP, crv: Ed25519, x } with the Ed25519 half of the signer key",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature, {
        jwk: { kty: "OKP", crv: "Ed25519", x: encodeBase64url(signer.ed25519PublicKey) },
      }),
      expected: error("malformed"),
    },
    {
      id: `${COMPOSITE_DIR}/jwk-with-private-member`,
      description: "The JWK carries a private member",
      recipe: "Composite JWK of the signer with priv set to its seeds",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature, {
        jwk: { ...publicKeyToJwk(publicKey), priv: encodeBase64url(concat(signer.mldsaSeed, signer.ed25519Seed)) },
      }),
      expected: error("malformed"),
    },
    {
      id: `${COMPOSITE_DIR}/unknown-domain`,
      description: "A valid signature presented in a domain outside the closed list",
      recipe: "Valid signature in jws:v1, verified in the domain jws:v2",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature, { domain: "jws:v2" }),
      expected: error("invalid_config"),
    },
    {
      id: `${COMPOSITE_DIR}/alg-eddsa`,
      description: "The algorithm is EdDSA",
      recipe: "Valid composite input with alg EdDSA",
      input: input(publicKey, "jws:v1", jwsMessage, validSignature, { alg: "EdDSA" }),
      expected: error("unsupported_alg"),
    },
  ];
  for (const vector of fabricated) {
    vectors.push({ ...vector, kind: "composite", fabricated: true });
  }
  return { keys: [signer, other], vectors: vectors.sort((a, b) => compareText(a.id, b.id)) };
}

export async function generateCompositeVectors(): Promise<{ vectors: CompositeVector[]; keys: unknown }> {
  const { keys, vectors } = await buildCompositeVectors();
  return {
    vectors,
    keys: {
      seed: `SHA-256("marquekey-vectors/v1/${COMPOSITE_DIR}/" + name + "/mldsa65") || SHA-256("marquekey-vectors/v1/${COMPOSITE_DIR}/" + name + "/ed25519")`,
      keys: keys.map((key) => ({
        name: key.name,
        seed: encodeBase64url(concat(key.mldsaSeed, key.ed25519Seed)),
        publicKey: encodeBase64url(publicKeyOf(key)),
      })),
    },
  };
}
