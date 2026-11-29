import { createPrivateKey, createPublicKey, type KeyObject, sign } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { COMPOSITE_ALGORITHM, type SignatureDomain, type SigningKey } from "../src/composite.ts";
import { utf8 } from "../src/encoding.ts";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SEED_BYTES = 32;

export interface DeterministicSigner {
  seed: Uint8Array;
  mldsaSeed: Uint8Array;
  ed25519Seed: Uint8Array;
  mldsaSecretKey: Uint8Array;
  mldsaPublicKey: Uint8Array;
  ed25519PublicKey: Uint8Array;
  ed25519Key: KeyObject;
  publicKey: Uint8Array;
}

export interface SignatureParts {
  mldsa: Uint8Array;
  ed25519: Uint8Array;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function deterministicSigner(seed: Uint8Array): DeterministicSigner {
  const mldsaSeed = seed.slice(0, SEED_BYTES);
  const ed25519Seed = seed.slice(SEED_BYTES);
  const { publicKey: mldsaPublicKey, secretKey: mldsaSecretKey } = ml_dsa65.keygen(mldsaSeed);
  const ed25519Key = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, ed25519Seed]),
    format: "der",
    type: "pkcs8",
  });
  const ed25519PublicKey = new Uint8Array(
    Buffer.from(createPublicKey(ed25519Key).export({ format: "jwk" }).x ?? "", "base64url"),
  );
  return {
    seed: new Uint8Array(seed),
    mldsaSeed,
    ed25519Seed,
    mldsaSecretKey,
    mldsaPublicKey,
    ed25519PublicKey,
    ed25519Key,
    publicKey: concatBytes(mldsaPublicKey, ed25519PublicKey),
  };
}

export function prefixedMessage(domain: SignatureDomain, message: Uint8Array): Uint8Array<ArrayBuffer> {
  return concatBytes(utf8(`${COMPOSITE_ALGORITHM}\n${domain}\n`), message);
}

export function signPrefixed(signer: DeterministicSigner, prefixed: Uint8Array): SignatureParts {
  return {
    mldsa: ml_dsa65.sign(prefixed, signer.mldsaSecretKey, { extraEntropy: false }),
    ed25519: new Uint8Array(sign(null, prefixed, signer.ed25519Key)),
  };
}

export function signParts(signer: DeterministicSigner, domain: SignatureDomain, message: Uint8Array): SignatureParts {
  return signPrefixed(signer, prefixedMessage(domain, message));
}

export function signComposite(
  signer: DeterministicSigner,
  domain: SignatureDomain,
  message: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const { mldsa, ed25519 } = signParts(signer, domain, message);
  return concatBytes(mldsa, ed25519);
}

export function signingKeyOf(signer: DeterministicSigner): SigningKey {
  return async (prefixed) => signPrefixed(signer, prefixed);
}
