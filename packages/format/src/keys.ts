import {
  COMPOSITE_ALGORITHM,
  COMPOSITE_BYTES,
  COMPOSITE_LENGTHS,
  type CompositeJwk,
  hasStrictEd25519Half,
} from "./composite.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { DOCUMENT_MODES, type DocumentMode, isJsonObject } from "./grammar.ts";
import { FormatError } from "./verifier-errors.ts";

export type { CompositeJwk };

const PUBLIC_KEY_PREFIX = "mk_pub_";
const PRIVATE_JWK_MEMBERS = ["priv", "d", "seed"];

function publicKeyBytes(text: string): Uint8Array {
  if (text.length !== COMPOSITE_LENGTHS.publicKey) {
    throw new FormatError("malformed");
  }
  const bytes = decodeBase64url(text);
  if (bytes.length !== COMPOSITE_BYTES.publicKey) {
    throw new FormatError("malformed");
  }
  return bytes;
}

export function encodePublicKey(mode: DocumentMode, publicKey: Uint8Array): string {
  return `${PUBLIC_KEY_PREFIX}${mode}_${publicKeyToJwk(publicKey).pub}`;
}

export function decodePublicKey(text: string): { mode: DocumentMode; publicKey: Uint8Array } {
  const mode = DOCUMENT_MODES.find((candidate) => text.startsWith(`${PUBLIC_KEY_PREFIX}${candidate}_`));
  if (mode === undefined) {
    throw new FormatError("invalid_config");
  }
  let publicKey: Uint8Array;
  try {
    publicKey = publicKeyBytes(text.slice(`${PUBLIC_KEY_PREFIX}${mode}_`.length));
  } catch {
    throw new FormatError("invalid_config");
  }
  if (!hasStrictEd25519Half(publicKey)) {
    throw new FormatError("invalid_config");
  }
  return { mode, publicKey };
}

export function publicKeyToJwk(publicKey: Uint8Array): CompositeJwk {
  if (publicKey.length !== COMPOSITE_BYTES.publicKey) {
    throw new FormatError("malformed");
  }
  return { kty: "AKP", alg: COMPOSITE_ALGORITHM, pub: encodeBase64url(publicKey) };
}

export function publicKeyFromJwk(jwk: unknown): Uint8Array {
  if (!isJsonObject(jwk) || PRIVATE_JWK_MEMBERS.some((member) => Object.hasOwn(jwk, member))) {
    throw new FormatError("malformed");
  }
  const { kty, alg, pub } = jwk;
  if (kty !== "AKP" || alg !== COMPOSITE_ALGORITHM || typeof pub !== "string") {
    throw new FormatError("malformed");
  }
  return publicKeyBytes(pub);
}

export async function thumbprint(publicKey: Uint8Array): Promise<string> {
  const jwk = publicKeyToJwk(publicKey);
  const requiredMembers = JSON.stringify({ alg: jwk.alg, kty: jwk.kty, pub: jwk.pub });
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(requiredMembers))));
}
