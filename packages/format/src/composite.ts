import * as mldsa from "#mldsa";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { FormatError } from "./verifier-errors.ts";

export const COMPOSITE_ALGORITHM = "mldsa65-ed25519";

export const SIGNATURE_DOMAINS = [
  "jws:v1",
  "instance-request:v1",
  "relay-batch:v1",
  "root-file:v1",
  "key-proof:v1",
] as const;
export type SignatureDomain = (typeof SIGNATURE_DOMAINS)[number];

const MLDSA_PUBLIC_KEY_BYTES = 1952;
const MLDSA_SIGNATURE_BYTES = 3309;
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const SEED_BYTES = 32;

export const COMPOSITE_BYTES = {
  publicKey: MLDSA_PUBLIC_KEY_BYTES + ED25519_PUBLIC_KEY_BYTES,
  seed: SEED_BYTES * 2,
  signature: MLDSA_SIGNATURE_BYTES + ED25519_SIGNATURE_BYTES,
} as const;

export const COMPOSITE_LENGTHS = {
  publicKey: Math.ceil((COMPOSITE_BYTES.publicKey * 4) / 3),
  seed: Math.ceil((COMPOSITE_BYTES.seed * 4) / 3),
  signature: Math.ceil((COMPOSITE_BYTES.signature * 4) / 3),
} as const;

export const RUNTIME_WITHOUT_MLDSA_NEXT_STEP =
  "Use Node 24.7 or newer, Bun, Deno, Go 1.27 without GOFIPS140=v1.0.0, or Python with a cryptography release that has ML-DSA";

const ED25519 = { name: "Ed25519" } as const;
const ED25519_PKCS8_PREFIX = [
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];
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

export interface CompositeSignatureParts {
  mldsa: Uint8Array;
  ed25519: Uint8Array;
}

export type ExternalSigner = (message: Uint8Array) => Promise<CompositeSignatureParts>;

export type SigningKey = string | ExternalSigner;

export interface CompositeJwk {
  kty: "AKP";
  alg: typeof COMPOSITE_ALGORITHM;
  pub: string;
}

export function littleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[index] ?? 0);
  }
  return value;
}

function isStrictPoint(encoded: Uint8Array): boolean {
  if (encoded.length !== ED25519_PUBLIC_KEY_BYTES) {
    return false;
  }
  const y = littleEndian(encoded) & SIGN_BIT_MASK;
  return y < FIELD_PRIME && !TORSION_Y.has(y);
}

export function hasStrictEd25519Half(publicKey: Uint8Array): boolean {
  return publicKey.length === COMPOSITE_BYTES.publicKey && isStrictPoint(publicKey.subarray(MLDSA_PUBLIC_KEY_BYTES));
}

export async function verifyEd25519(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  if (
    signature.length !== ED25519_SIGNATURE_BYTES ||
    !isStrictPoint(publicKey) ||
    !isStrictPoint(signature.subarray(0, ED25519_PUBLIC_KEY_BYTES)) ||
    littleEndian(signature.subarray(ED25519_PUBLIC_KEY_BYTES)) >= GROUP_ORDER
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

let detected: Promise<boolean> | undefined;

function detectMldsa(): Promise<boolean> {
  detected ??= mldsa.isAvailable();
  return detected;
}

export async function assertMldsaRuntime(isAvailable: () => Promise<boolean> = detectMldsa): Promise<void> {
  if (!(await isAvailable())) {
    throw new FormatError("invalid_config", "runtime_without_mldsa");
  }
}

function assertDomain(domain: string): asserts domain is SignatureDomain {
  if (!(SIGNATURE_DOMAINS as readonly string[]).includes(domain)) {
    throw new FormatError("invalid_config");
  }
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

function signedMessage(domain: SignatureDomain, message: Uint8Array): Uint8Array {
  return concat(utf8(`${COMPOSITE_ALGORITHM}\n${domain}\n`), message);
}

function exactBytes(value: string | Uint8Array, length: number): Uint8Array {
  if (typeof value !== "string") {
    if (value.length !== length) {
      throw new FormatError("malformed");
    }
    return value;
  }
  if (value.length !== Math.ceil((length * 4) / 3)) {
    throw new FormatError("malformed");
  }
  const bytes = decodeBase64url(value);
  if (bytes.length !== length) {
    throw new FormatError("malformed");
  }
  return bytes;
}

function seedsOf(seed: string): { mldsa: Uint8Array; ed25519: Uint8Array } {
  let bytes: Uint8Array;
  try {
    bytes = exactBytes(seed, COMPOSITE_BYTES.seed);
  } catch {
    throw new FormatError("invalid_config");
  }
  return { mldsa: bytes.slice(0, SEED_BYTES), ed25519: bytes.slice(SEED_BYTES) };
}

function ed25519PrivateKey(seed: Uint8Array, extractable: boolean): Promise<CryptoKey> {
  const pkcs8 = new Uint8Array([...ED25519_PKCS8_PREFIX, ...seed]);
  return crypto.subtle.importKey("pkcs8", pkcs8, ED25519, extractable, ["sign"]);
}

async function ed25519PublicKey(seed: Uint8Array): Promise<Uint8Array> {
  const { x } = await crypto.subtle.exportKey("jwk", await ed25519PrivateKey(seed, true));
  return decodeBase64url(x ?? "");
}

async function signEd25519(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.sign(ED25519, await ed25519PrivateKey(seed, false), new Uint8Array(message)),
  );
}

export async function publicKeyOf(seed: string): Promise<string> {
  await assertMldsaRuntime();
  const seeds = seedsOf(seed);
  const [mldsaPublicKey, ed25519Key] = await Promise.all([
    mldsa.publicKeyOf(seeds.mldsa),
    ed25519PublicKey(seeds.ed25519),
  ]);
  return encodeBase64url(concat(mldsaPublicKey, ed25519Key));
}

export async function generateSigningKey(): Promise<{ seed: string; publicKey: string }> {
  const seed = encodeBase64url(crypto.getRandomValues(new Uint8Array(COMPOSITE_BYTES.seed)));
  return { seed, publicKey: await publicKeyOf(seed) };
}

async function signWithSeed(seed: string, message: Uint8Array): Promise<CompositeSignatureParts> {
  await assertMldsaRuntime();
  const seeds = seedsOf(seed);
  const [mldsaSignature, ed25519Signature] = await Promise.all([
    mldsa.sign(seeds.mldsa, message),
    signEd25519(seeds.ed25519, message),
  ]);
  return { mldsa: mldsaSignature, ed25519: ed25519Signature };
}

export async function sign(signer: SigningKey, domain: SignatureDomain, message: Uint8Array): Promise<string> {
  assertDomain(domain);
  const bytes = signedMessage(domain, message);
  const parts = typeof signer === "string" ? await signWithSeed(signer, bytes) : await signer(bytes);
  if (parts.mldsa.length !== MLDSA_SIGNATURE_BYTES || parts.ed25519.length !== ED25519_SIGNATURE_BYTES) {
    throw new FormatError("invalid_config");
  }
  return encodeBase64url(concat(parts.mldsa, parts.ed25519));
}

export async function verify(
  publicKey: string | Uint8Array,
  domain: SignatureDomain,
  message: Uint8Array,
  signature: string | Uint8Array,
): Promise<void> {
  await assertMldsaRuntime();
  assertDomain(domain);
  const keyBytes = exactBytes(publicKey, COMPOSITE_BYTES.publicKey);
  const signatureBytes = exactBytes(signature, COMPOSITE_BYTES.signature);
  const bytes = signedMessage(domain, message);
  const [isMldsaValid, isEd25519Valid] = await Promise.all([
    mldsa.verify(
      keyBytes.subarray(0, MLDSA_PUBLIC_KEY_BYTES),
      signatureBytes.subarray(0, MLDSA_SIGNATURE_BYTES),
      bytes,
    ),
    verifyEd25519(keyBytes.subarray(MLDSA_PUBLIC_KEY_BYTES), signatureBytes.subarray(MLDSA_SIGNATURE_BYTES), bytes),
  ]);
  if (!isMldsaValid || !isEd25519Valid) {
    throw new FormatError("bad_signature");
  }
}
