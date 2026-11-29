import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConformanceVector } from "../conformance/types.ts";
import { REVOCATION_TYP } from "../src/grammar.ts";
import type { Json } from "./differential.json.ts";
import type { VectorKeyEntry } from "./vectors.keys.ts";

export type Input = Record<string, unknown>;

export interface Signer {
  seed: Uint8Array;
  publicKey: Uint8Array;
  x: string;
  kid: string;
  root?: string;
  key: KeyObject;
  verifier: KeyObject;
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
}

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SIGNATURE_BYTES = 64;
const SPLICE_MAX_TOKEN_LENGTH = 4096;

export const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64url");
export const unb64 = (text: string) => Buffer.from(text, "base64url");

function signerFrom(entry: VectorKeyEntry): Signer {
  const seed = Buffer.from(entry.seed, "hex");
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  return {
    seed,
    publicKey: unb64(entry.x),
    x: entry.x,
    kid: entry.kid,
    ...(entry.publicKey === undefined ? {} : { root: entry.publicKey }),
    key,
    verifier: createPublicKey(key),
  };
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
  };
}

export function signerOf(corpus: Corpus, token: string): Signer | undefined {
  const cached = corpus.signerCache.get(token);
  if (cached !== undefined) {
    return cached ?? undefined;
  }
  const [header = "", payload = "", signature = ""] = token.split(".");
  const bytes = unb64(signature);
  const found =
    bytes.length === SIGNATURE_BYTES
      ? corpus.signers.find((signer) => verify(null, Buffer.from(`${header}.${payload}`), signer.verifier, bytes))
      : undefined;
  corpus.signerCache.set(token, found ?? null);
  return found;
}

export function seal(header: string, payload: string, signer: Signer | undefined, fallback: string): string {
  if (signer === undefined) {
    return `${header}.${payload}.${fallback}`;
  }
  return `${header}.${payload}.${b64(sign(null, Buffer.from(`${header}.${payload}`), signer.key))}`;
}

export function signJson(header: Json, payload: Json, signer: Signer): string {
  return seal(b64(JSON.stringify(header)), b64(JSON.stringify(payload)), signer, "");
}

export function thumbprintOf(x: string): string {
  return b64(createHash("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`).digest());
}
