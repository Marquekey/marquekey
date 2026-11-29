import {
  COMPOSITE_LENGTHS,
  type CompositeJwk,
  decodePublicKey,
  encodePublicKey,
  generateSigningKey,
  publicKeyOf,
  publicKeyToJwk,
  thumbprint,
} from "@marquekey/format/sign";

export type RootMode = "test" | "live";

const SEED = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.seed}}$`);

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
  jwk: CompositeJwk;
  privateKey: string;
  signingKey: string;
}

export function bytesOf(jwk: CompositeJwk): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(jwk.pub, "base64url"));
}

export async function generateKeyPair(): Promise<KeyPair> {
  const { seed, publicKey } = await generateSigningKey();
  const jwk = publicKeyToJwk(new Uint8Array(Buffer.from(publicKey, "base64url")));
  return { jwk, privateKey: seed, signingKey: seed };
}

export async function signingKeyOf(jwk: CompositeJwk, privateKey: string): Promise<string> {
  if (!SEED.test(privateKey)) {
    throw new RootSigningError("invalid_key", "the private key is not a base64url mldsa65-ed25519 seed");
  }
  let derived: string;
  try {
    derived = await publicKeyOf(privateKey);
  } catch {
    throw new RootSigningError("invalid_key", "the key pair cannot be imported");
  }
  if (derived !== jwk.pub) {
    throw new RootSigningError("invalid_key", "the public key does not match the private key");
  }
  return privateKey;
}

export function encodeRootPublicKey(mode: RootMode, jwk: CompositeJwk): string {
  return encodePublicKey(mode, bytesOf(jwk));
}

export function decodeRootPublicKey(text: string): { mode: RootMode; jwk: CompositeJwk } {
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

export function keyId(jwk: CompositeJwk): Promise<string> {
  return thumbprint(bytesOf(jwk));
}

export function keyThumbprintOf(publicKey: string): Promise<string> {
  return thumbprint(new Uint8Array(Buffer.from(publicKey, "base64url")));
}
