import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { COMPOSITE_LENGTHS, type SigningKey, signComposite, verifyComposite } from "@marquekey/format/sign";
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

const PREFIXED_ID_MAX = "abcde_".length + 64;
const PREFIXED_ID = /^[a-z]{2,5}_[0-9A-Za-z]{1,64}$/;
const ISSUER_SUB_MAX = "abcde_".length + 26;
const ISSUER_SUB = /^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SEED = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.seed}}$`);
const THUMBPRINT_LENGTH = Math.ceil((32 * 4) / 3);
const THUMBPRINT = new RegExp(`^[A-Za-z0-9_-]{${THUMBPRINT_LENGTH}}$`);
const SIGNATURE = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.signature}}$`);
const ROOT_PUBLIC_KEY_MAX = COMPOSITE_LENGTHS.publicKey + "mk_pub_live_".length;
const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const JWS_MAX_BYTES = FORMAT_LIMITS.jwsBytes;
const ROOT_FILE_VERSION = 1;
const ROOT_FILE_DOMAIN = "root-file:v1";
export const ROOT_FILE_MAX_SUBS = 10_000;

const ROOT_FILE_SKELETON_BYTES = JSON.stringify({
  v: ROOT_FILE_VERSION,
  vendor: "",
  product: "",
  mode: "live",
  kid: "",
  publicKey: "",
  privateKey: "",
  revocation: "",
  subs: [],
  subKeys: {},
  sig: "",
}).length;

export const ROOT_FILE_MAX_BYTES =
  ROOT_FILE_SKELETON_BYTES +
  2 * PREFIXED_ID_MAX +
  THUMBPRINT_LENGTH +
  ROOT_PUBLIC_KEY_MAX +
  COMPOSITE_LENGTHS.seed +
  JWS_MAX_BYTES +
  COMPOSITE_LENGTHS.signature +
  ROOT_FILE_MAX_SUBS * (ISSUER_SUB_MAX + '"",'.length) +
  ROOT_FILE_MAX_SUBS * (ISSUER_SUB_MAX + THUMBPRINT_LENGTH + '"":"",'.length);

const unsignedRootFileSchema = z.strictObject({
  v: z.literal(ROOT_FILE_VERSION),
  vendor: z.string().regex(PREFIXED_ID),
  product: z.string().regex(PREFIXED_ID),
  mode: z.enum(["test", "live"]),
  kid: z.string().regex(THUMBPRINT),
  publicKey: z.string().min(1).max(ROOT_PUBLIC_KEY_MAX),
  privateKey: z.string().regex(SEED),
  revocation: z.string().regex(JWS).max(JWS_MAX_BYTES).nullable(),
  subs: z.array(z.string().regex(ISSUER_SUB)).max(ROOT_FILE_MAX_SUBS),
  subKeys: z
    .record(z.string().regex(ISSUER_SUB), z.string().regex(THUMBPRINT))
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
}): Promise<RootSigner & { signingKey: string }> {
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
  const sig = await signComposite(signer.signingKey, ROOT_FILE_DOMAIN, canonical(unsigned));
  return { ...unsigned, sig };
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
  if (signer.kid !== unsigned.kid) {
    throw invalidFile("the kid of the root file is not the thumbprint of its public key", "keys");
  }
  const { jwk } = decodeRootPublicKey(unsigned.publicKey);
  const isSigned = await verifyComposite(bytesOf(jwk), ROOT_FILE_DOMAIN, canonical(unsigned), sig).then(
    () => true,
    () => false,
  );
  if (!isSigned || signer.mode !== unsigned.mode) {
    throw invalidFile("the root file was edited after its root signed it", "edited");
  }
  return { file: parsed.data, signer };
}
