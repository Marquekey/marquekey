import type { SigningKey } from "@marquekey/format/sign";
import { z } from "zod";
import {
  bytesOf,
  decodeRootPublicKey,
  encodeRootPublicKey,
  generateKeyPair,
  keyId,
  type RootFileProblem,
  type RootMode,
  RootSigningError,
  signingKeyOf,
} from "./keys.ts";

export interface RootSigner {
  kid: string;
  mode: RootMode;
  publicKey: string;
  signingKey: SigningKey;
}

export interface RootKey {
  kid: string;
  mode: RootMode;
  publicKey: string;
  privateKey: string;
}

const ED25519 = { name: "Ed25519" } as const;
const PREFIXED_ID = /^[a-z]{2,5}_[0-9A-Za-z]{1,64}$/;
const ISSUER_SUB = /^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SEED = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_X = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const JWS_MAX_BYTES = 65_536;
const ROOT_FILE_VERSION = 1;
export const ROOT_FILE_MAX_SUBS = 10_000;

const unsignedRootFileSchema = z.strictObject({
  v: z.literal(ROOT_FILE_VERSION),
  vendor: z.string().regex(PREFIXED_ID),
  product: z.string().regex(PREFIXED_ID),
  mode: z.enum(["test", "live"]),
  kid: z.string().min(1).max(64),
  publicKey: z.string().min(1).max(64),
  privateKey: z.string().regex(SEED),
  revocation: z.string().regex(JWS).max(JWS_MAX_BYTES).nullable(),
  subs: z.array(z.string().regex(ISSUER_SUB)).max(ROOT_FILE_MAX_SUBS),
  subKeys: z
    .record(z.string().regex(ISSUER_SUB), z.string().regex(PUBLIC_KEY_X))
    .refine((keys) => Object.keys(keys).length <= ROOT_FILE_MAX_SUBS)
    .optional(),
});

const rootFileSchema = unsignedRootFileSchema.extend({ sig: z.string().regex(SIGNATURE) });

export type RootFile = z.infer<typeof rootFileSchema>;
type UnsignedRootFile = z.infer<typeof unsignedRootFileSchema>;

function canonical(file: UnsignedRootFile): Uint8Array<ArrayBuffer> {
  const ordered = Object.fromEntries(Object.entries(file).sort(([a], [b]) => (a < b ? -1 : 1)));
  return new TextEncoder().encode(JSON.stringify(ordered));
}

export async function newRootKey(mode: RootMode): Promise<RootKey> {
  const pair = await generateKeyPair();
  return {
    kid: await keyId(pair.jwk),
    mode,
    publicKey: encodeRootPublicKey(mode, pair.jwk),
    privateKey: pair.privateKey,
  };
}

export async function rootSignerOf(input: {
  publicKey: string;
  privateKey: string;
}): Promise<RootSigner & { signingKey: CryptoKey }> {
  const { mode, jwk } = decodeRootPublicKey(input.publicKey);
  return {
    kid: await keyId(jwk),
    mode,
    publicKey: input.publicKey,
    signingKey: await signingKeyOf(jwk, input.privateKey),
  };
}

export function rootKidOf(publicKey: string): Promise<string> {
  return keyId(decodeRootPublicKey(publicKey).jwk);
}

function invalidFile(message: string, problem: RootFileProblem): RootSigningError {
  return new RootSigningError("invalid_root_file", message, problem);
}

export async function rootFileOf(input: {
  vendor: string;
  product: string;
  root: RootKey;
  revocation: string | null;
  subs: readonly string[];
  subKeys: ReadonlyMap<string, string>;
}): Promise<RootFile> {
  const subs = [...new Set(input.subs)].sort();
  const unsigned: UnsignedRootFile = {
    v: ROOT_FILE_VERSION,
    vendor: input.vendor,
    product: input.product,
    mode: input.root.mode,
    kid: input.root.kid,
    publicKey: input.root.publicKey,
    privateKey: input.root.privateKey,
    revocation: input.revocation,
    subs,
    subKeys: Object.fromEntries(
      subs.flatMap((sub) => {
        const x = input.subKeys.get(sub);
        return x === undefined ? [] : [[sub, x]];
      }),
    ),
  };
  const signer = await rootSignerOf(input.root);
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, signer.signingKey, canonical(unsigned)));
  return { ...unsigned, sig: Buffer.from(signature).toString("base64url") };
}

export async function readRootFile(value: unknown): Promise<{ file: RootFile; signer: RootSigner }> {
  const parsed = rootFileSchema.safeParse(value);
  if (!parsed.success) {
    throw invalidFile("the root file does not have the fields of a root backup", "shape");
  }
  const { sig, ...unsigned } = parsed.data;
  let signer: RootSigner;
  try {
    signer = await rootSignerOf(unsigned);
  } catch {
    throw invalidFile("the keys of the root file do not match", "keys");
  }
  const { jwk } = decodeRootPublicKey(unsigned.publicKey);
  const publicKey = await crypto.subtle.importKey("raw", bytesOf(jwk), ED25519, false, ["verify"]);
  const isSigned = await crypto.subtle.verify(
    ED25519,
    publicKey,
    new Uint8Array(Buffer.from(sig, "base64url")),
    canonical(unsigned),
  );
  if (!isSigned || signer.kid !== unsigned.kid || signer.mode !== unsigned.mode) {
    throw invalidFile("the root file was edited after its root signed it", "edited");
  }
  return { file: parsed.data, signer };
}
