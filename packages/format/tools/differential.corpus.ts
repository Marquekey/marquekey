import { createHash, createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConformanceVector } from "../conformance/types.ts";
import { COMPOSITE_BYTES, type SignatureDomain } from "../src/composite.ts";
import { REVOCATION_TYP } from "../src/grammar.ts";
import type { Json } from "./differential.json.ts";
import type { VectorKeyEntry } from "./vectors.keys.ts";
import { type DeterministicSigner, deterministicSigner, prefixedMessage, signComposite } from "./vectors.signer.ts";

export type Input = Record<string, unknown>;

export interface Signer {
  composite: DeterministicSigner;
  pub: string;
  kid: string;
  root?: string;
}

export interface Corpus {
  vectors: ConformanceVector[];
  signers: Signer[];
  rootSigners: Signer[];
  segments: string[];
  requests: string[];
  revocations: string[];
  states: Json[];
  roots: string[];
  products: string[];
  signerCache: Map<string, Signer | null>;
  compositeSigners: DeterministicSigner[];
}

const MLDSA_SIGNATURE_BYTES = 3309;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SPLICE_MAX_TOKEN_LENGTH = 4096;

export const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64url");
export const unb64 = (text: string) => Buffer.from(text, "base64url");

function signerFrom(entry: VectorKeyEntry): Signer {
  return {
    composite: deterministicSigner(Buffer.from(entry.seed, "hex")),
    pub: entry.pub,
    kid: entry.kid,
    ...(entry.publicKey === undefined ? {} : { root: entry.publicKey }),
  };
}

function signedBy(signer: Signer, prefixed: Uint8Array, ed25519: Uint8Array): boolean {
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, signer.composite.ed25519PublicKey]),
    format: "der",
    type: "spki",
  });
  return verify(null, prefixed, key, ed25519);
}

export function signWith(signer: Signer, domain: SignatureDomain, message: Uint8Array): Uint8Array {
  return signComposite(signer.composite, domain, message);
}

function jwsSegments(vector: ConformanceVector): string[] {
  const input = vector.input as Input;
  if (typeof input.bundle === "string") {
    return input.bundle.split("~").slice(1);
  }
  return typeof input.token === "string" ? [input.token] : [];
}

export function parseObject(bytes: Buffer): Record<string, Json> | undefined {
  try {
    const value = JSON.parse(bytes.toString("utf8")) as Json;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function claimsOf(token: string): Record<string, Json> {
  return parseObject(unb64(token.split(".")[1] ?? "")) ?? {};
}

function headerOf(token: string): Record<string, Json> {
  return parseObject(unb64(token.split(".")[0] ?? "")) ?? {};
}

export async function loadCorpus(directory: string): Promise<Corpus> {
  const index = JSON.parse(await readFile(join(directory, "index.json"), "utf8")) as { vectors: { file: string }[] };
  const vectors = await Promise.all(
    index.vectors.map(
      async ({ file }) => JSON.parse(await readFile(join(directory, file), "utf8")) as ConformanceVector,
    ),
  );
  const keys = JSON.parse(await readFile(join(directory, "keys.json"), "utf8")) as { keys: VectorKeyEntry[] };
  const signers = keys.keys.map(signerFrom);
  const compositeKeys = JSON.parse(await readFile(join(directory, "composite", "keys.json"), "utf8")) as {
    keys: { seed: string }[];
  };
  const tokens = [...new Set(vectors.flatMap(jwsSegments))];
  const states = vectors.flatMap((vector) => {
    const state = (vector.expected as { state?: Json }).state;
    return state === undefined ? [] : [state];
  });
  const products = vectors.flatMap((vector) => {
    const product = (vector.input as Input).product;
    return typeof product === "string" ? [product] : [];
  });
  return {
    vectors,
    signers,
    rootSigners: signers.filter((signer) => signer.root !== undefined),
    segments: tokens.filter((token) => token.length < SPLICE_MAX_TOKEN_LENGTH),
    requests: vectors.filter((vector) => vector.kind === "request").flatMap(jwsSegments),
    revocations: tokens.filter((token) => headerOf(token).typ === REVOCATION_TYP),
    states,
    roots: signers.flatMap((signer) => (signer.root === undefined ? [] : [signer.root])),
    products: [...new Set(products)],
    signerCache: new Map(),
    compositeSigners: compositeKeys.keys.map((key) => deterministicSigner(unb64(key.seed))),
  };
}

export function signerOf(corpus: Corpus, token: string): Signer | undefined {
  const cached = corpus.signerCache.get(token);
  if (cached !== undefined) {
    return cached ?? undefined;
  }
  const [header = "", payload = "", signature = ""] = token.split(".");
  const bytes = unb64(signature);
  const prefixed = prefixedMessage("jws:v1", Buffer.from(`${header}.${payload}`));
  const found =
    bytes.length === COMPOSITE_BYTES.signature
      ? corpus.signers.find((signer) => signedBy(signer, prefixed, bytes.subarray(MLDSA_SIGNATURE_BYTES)))
      : undefined;
  corpus.signerCache.set(token, found ?? null);
  return found;
}

export function seal(header: string, payload: string, signer: Signer | undefined, fallback: string): string {
  if (signer === undefined) {
    return `${header}.${payload}.${fallback}`;
  }
  return `${header}.${payload}.${b64(signWith(signer, "jws:v1", Buffer.from(`${header}.${payload}`)))}`;
}

export function signJson(header: Json, payload: Json, signer: Signer): string {
  return seal(b64(JSON.stringify(header)), b64(JSON.stringify(payload)), signer, "");
}

export function thumbprintOf(pub: string): string {
  return b64(createHash("sha256").update(`{"alg":"mldsa65-ed25519","kty":"AKP","pub":"${pub}"}`).digest());
}
