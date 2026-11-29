import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { BASE64URL_32_BYTES, DOCUMENT_MODES, type DocumentMode, isJsonObject } from "./grammar.ts";
import { FormatError } from "./verifier-errors.ts";

export const SIGNATURE_BYTES = 64;

const ED25519 = { name: "Ed25519" } as const;
const PUBLIC_KEY_BYTES = 32;
const PUBLIC_KEY_PREFIX = "mk_pub_";
const FIELD_PRIME = 2n ** 255n - 19n;
export const GROUP_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const SIGN_BIT_MASK = (1n << 255n) - 1n;
const TORSION_Y = new Set([
  0n,
  1n,
  FIELD_PRIME - 1n,
  0x05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826n,
  0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n,
]);

export interface Ed25519Jwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
}

export function littleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[index] ?? 0);
  }
  return value;
}

function isStrictPoint(encoded: Uint8Array): boolean {
  if (encoded.length !== PUBLIC_KEY_BYTES) {
    return false;
  }
  const y = littleEndian(encoded) & SIGN_BIT_MASK;
  return y < FIELD_PRIME && !TORSION_Y.has(y);
}

export async function verifyEd25519(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  if (
    signature.length !== SIGNATURE_BYTES ||
    !isStrictPoint(publicKey) ||
    !isStrictPoint(signature.subarray(0, PUBLIC_KEY_BYTES)) ||
    littleEndian(signature.subarray(PUBLIC_KEY_BYTES)) >= GROUP_ORDER
  ) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), ED25519, false, ["verify"]);
    return await crypto.subtle.verify(ED25519, key, new Uint8Array(signature), new Uint8Array(message));
  } catch {
    return false;
  }
}

export async function signEd25519(privateKey: CryptoKey, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, new Uint8Array(message)));
}

export function encodePublicKey(mode: DocumentMode, publicKey: Uint8Array): string {
  return `${PUBLIC_KEY_PREFIX}${mode}_${publicKeyToJwk(publicKey).x}`;
}

export function decodePublicKey(text: string): { mode: DocumentMode; publicKey: Uint8Array } {
  const mode = DOCUMENT_MODES.find((candidate) => text.startsWith(`${PUBLIC_KEY_PREFIX}${candidate}_`));
  const body = mode === undefined ? "" : text.slice(`${PUBLIC_KEY_PREFIX}${mode}_`.length);
  if (mode === undefined || !BASE64URL_32_BYTES.test(body)) {
    throw new FormatError("invalid_config");
  }
  const publicKey = decodeBase64url(body);
  if (!isStrictPoint(publicKey)) {
    throw new FormatError("invalid_config");
  }
  return { mode, publicKey };
}

export function publicKeyToJwk(publicKey: Uint8Array): Ed25519Jwk {
  if (publicKey.length !== PUBLIC_KEY_BYTES) {
    throw new FormatError("malformed");
  }
  return { kty: "OKP", crv: "Ed25519", x: encodeBase64url(publicKey) };
}

export function publicKeyFromJwk(jwk: unknown): Uint8Array {
  if (!isJsonObject(jwk) || Object.hasOwn(jwk, "d")) {
    throw new FormatError("malformed");
  }
  const { kty, crv, x } = jwk;
  if (kty !== "OKP" || crv !== "Ed25519" || typeof x !== "string" || !BASE64URL_32_BYTES.test(x)) {
    throw new FormatError("malformed");
  }
  return decodeBase64url(x);
}

export async function thumbprint(publicKey: Uint8Array): Promise<string> {
  const jwk = publicKeyToJwk(publicKey);
  const requiredMembers = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(requiredMembers))));
}
