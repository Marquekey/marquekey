import { decodePublicKey, type Ed25519Jwk, encodePublicKey, publicKeyToJwk, thumbprint } from "@marquekey/format/sign";

export type RootMode = "test" | "live";

const ED25519 = { name: "Ed25519" } as const;
const SEED = /^[A-Za-z0-9_-]{43}$/;
const PROBE = new TextEncoder().encode("marquekey root-signing probe");

export type RootSigningErrorCode = "invalid_key" | "invalid_root_file" | "invalid_request" | "issuer_sub_taken";

export type RootFileProblem = "shape" | "keys" | "edited";

export class RootSigningError extends Error {
  readonly code: RootSigningErrorCode;
  readonly problem: RootFileProblem | null;

  constructor(code: RootSigningErrorCode, message: string, problem: RootFileProblem | null = null) {
    super(message);
    this.code = code;
    this.problem = problem;
  }
}

export interface KeyPair {
  jwk: Ed25519Jwk;
  privateKey: string;
  signingKey: CryptoKey;
}

export function bytesOf(jwk: Ed25519Jwk): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(jwk.x, "base64url"));
}

export async function generateKeyPair(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey(ED25519, true, ["sign", "verify"])) as CryptoKeyPair;
  const exported = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (typeof exported.d !== "string" || typeof exported.x !== "string") {
    throw new RootSigningError("invalid_key", "the generated key has no private part");
  }
  const jwk = publicKeyToJwk(new Uint8Array(Buffer.from(exported.x, "base64url")));
  return { jwk, privateKey: exported.d, signingKey: await signingKeyOf(jwk, exported.d) };
}

export async function signingKeyOf(jwk: Ed25519Jwk, privateKey: string): Promise<CryptoKey> {
  if (!SEED.test(privateKey)) {
    throw new RootSigningError("invalid_key", "the private key is not a base64url Ed25519 seed");
  }
  let key: CryptoKey;
  let publicKey: CryptoKey;
  try {
    key = await crypto.subtle.importKey("jwk", { ...jwk, d: privateKey }, ED25519, false, ["sign"]);
    publicKey = await crypto.subtle.importKey("raw", bytesOf(jwk), ED25519, false, ["verify"]);
  } catch {
    throw new RootSigningError("invalid_key", "the key pair cannot be imported");
  }
  const signature = await crypto.subtle.sign(ED25519, key, PROBE);
  if (!(await crypto.subtle.verify(ED25519, publicKey, signature, PROBE))) {
    throw new RootSigningError("invalid_key", "the public key does not match the private key");
  }
  return key;
}

export function encodeRootPublicKey(mode: RootMode, jwk: Ed25519Jwk): string {
  return encodePublicKey(mode, bytesOf(jwk));
}

export function decodeRootPublicKey(text: string): { mode: RootMode; jwk: Ed25519Jwk } {
  let decoded: ReturnType<typeof decodePublicKey>;
  try {
    decoded = decodePublicKey(text);
  } catch {
    throw new RootSigningError("invalid_key", "the public key is not a valid mk_pub_ key");
  }
  if (decoded.mode === "dev") {
    throw new RootSigningError("invalid_key", "a development root is not a server root");
  }
  return { mode: decoded.mode, jwk: publicKeyToJwk(decoded.publicKey) };
}

export function keyId(jwk: Ed25519Jwk): Promise<string> {
  return thumbprint(bytesOf(jwk));
}
