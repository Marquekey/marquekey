import { decodeBase64url, utf8 } from "../src/encoding.ts";
import type { DocumentMode } from "../src/sign.ts";
import { encodePublicKey, publicKeyToJwk, thumbprint } from "../src/sign.ts";

export const SEED_PREFIX = "marquekey-vectors/v1/";

export const PKCS8_ED25519_PREFIX = [
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

const KEY_ROLES = ["root", "issuer", "instance"] as const;
type VectorKeyRole = (typeof KEY_ROLES)[number];

const KEY_SPECS = {
  "root-live": { role: "root", mode: "live" },
  "root-live-second": { role: "root", mode: "live" },
  "root-live-unknown": { role: "root", mode: "live" },
  "root-live-4": { role: "root", mode: "live" },
  "root-live-5": { role: "root", mode: "live" },
  "root-live-6": { role: "root", mode: "live" },
  "root-live-7": { role: "root", mode: "live" },
  "root-live-8": { role: "root", mode: "live" },
  "root-live-9": { role: "root", mode: "live" },
  "root-test": { role: "root", mode: "test" },
  "root-dev": { role: "root", mode: "dev" },
  issuer: { role: "issuer" },
  instance: { role: "instance" },
  "instance-other": { role: "instance" },
} as const satisfies Record<string, { role: VectorKeyRole; mode?: DocumentMode }>;

export type VectorKeyName = keyof typeof KEY_SPECS;

export interface VectorKey {
  name: VectorKeyName;
  role: VectorKeyRole;
  seed: Uint8Array;
  privateKey: CryptoKey;
  publicKey: Uint8Array;
  kid: string;
}

export interface RootVectorKey extends VectorKey {
  encoded: string;
}

export type VectorKeys = {
  [Name in VectorKeyName]: (typeof KEY_SPECS)[Name] extends { role: "root" } ? RootVectorKey : VectorKey;
};

export interface VectorKeyEntry {
  name: string;
  role: VectorKeyRole;
  seed: string;
  x: string;
  kid: string;
  publicKey?: string;
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : 1;
}

export function hexOf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export async function seedOf(name: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(`${SEED_PREFIX}${name}`)));
}

async function deriveKey(name: VectorKeyName): Promise<VectorKey | RootVectorKey> {
  const spec: { role: VectorKeyRole; mode?: DocumentMode } = KEY_SPECS[name];
  const seed = await seedOf(name);
  const pkcs8 = new Uint8Array([...PKCS8_ED25519_PREFIX, ...seed]);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const { x = "" } = await crypto.subtle.exportKey("jwk", privateKey);
  const publicKey = decodeBase64url(x);
  const kid = await thumbprint(publicKey);
  const encoded = spec.mode === undefined ? {} : { encoded: encodePublicKey(spec.mode, publicKey) };
  return { name, role: spec.role, seed, privateKey, publicKey, kid, ...encoded };
}

export async function deriveVectorKeys(): Promise<VectorKeys> {
  const names = Object.keys(KEY_SPECS) as VectorKeyName[];
  const keys = await Promise.all(names.map(deriveKey));
  return Object.fromEntries(keys.map((key) => [key.name, key])) as VectorKeys;
}

export function describeKeys(keys: VectorKeys): { seed: string; keys: VectorKeyEntry[] } {
  const all: (VectorKey & { encoded?: string })[] = Object.values(keys);
  return {
    seed: `SHA-256("${SEED_PREFIX}" + name)`,
    keys: all
      .sort((a, b) => compareText(a.name, b.name))
      .map((key) => ({
        name: key.name,
        role: key.role,
        seed: hexOf(key.seed),
        x: publicKeyToJwk(key.publicKey).x,
        kid: key.kid,
        ...(key.encoded === undefined ? {} : { publicKey: key.encoded }),
      })),
  };
}
