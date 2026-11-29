import {
  type CertificateClaims,
  encodePublicKey,
  formatBundle,
  type LicenseClaims,
  publicKeyToJwk,
  signCertificate,
  signLicense,
  type Term,
  thumbprint,
} from "@marquekey/format/sign";
import { loadContracts } from "../contracts.ts";
import { invalidConfig } from "../errors.ts";

const DAY = 86_400;
const MAX_LIFE = 30 * DAY;
const DEFAULT_SERVER = "http://127.0.0.1:4242";
const ROOT_FILE = "dev-root.json";
const APP_DIR = "marquekey";
const PKCS8_ED25519_PREFIX = Uint8Array.of(
  0x30,
  0x2e,
  0x02,
  0x01,
  0x00,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x04,
  0x22,
  0x04,
  0x20,
);

export interface DevBundleOptions {
  product: string;
  instance: string;
  rootFile?: string;
  licenseId?: string;
  plan?: string;
  customer?: string;
  customerName?: string;
  features?: string[];
  limits?: Record<string, number>;
  issuedAt?: Date;
  expiresAt?: Date;
  graceSeconds?: number;
  contractEndsAt?: Date;
  term?: Term;
  metadata?: Record<string, unknown>;
  request?: string;
  server?: string;
  clock?: () => number;
}

interface SavedRoot {
  version: number;
  publicKey: string;
  privateKey: string;
  issuer: { id: string; privateKey: string };
}

interface Key {
  privateKey: CryptoKey;
  publicKey: Uint8Array;
}

async function rootFailure(cause?: unknown): Promise<Error> {
  await loadContracts();
  return invalidConfig("rootFile", cause);
}

async function defaultRootFile(): Promise<string> {
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const env = process.env;
  const config =
    process.platform === "win32"
      ? env.APPDATA
      : (env.XDG_CONFIG_HOME ?? (env.HOME === undefined ? undefined : join(env.HOME, ".config")));
  return join(config ?? join(homedir(), ".config"), APP_DIR, ROOT_FILE);
}

function seedBytes(text: unknown): Uint8Array | null {
  if (typeof text !== "string") {
    return null;
  }
  const seed = Buffer.from(text, "base64url");
  return seed.length === 32 && seed.toString("base64url") === text ? seed : null;
}

async function keyOf(text: unknown): Promise<Key> {
  const seed = seedBytes(text);
  if (seed === null) {
    throw await rootFailure();
  }
  const pkcs8 = new Uint8Array([...PKCS8_ED25519_PREFIX, ...seed]);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", privateKey);
  return { privateKey, publicKey: new Uint8Array(Buffer.from(x ?? "", "base64url")) };
}

async function readRoot(
  rootFile: string | undefined,
): Promise<{ root: Key; issuer: Key; issuerId: string; publicKey: string }> {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(rootFile ?? (await defaultRootFile()), "utf8").catch(async (cause: unknown) => {
    throw await rootFailure(cause);
  });
  let saved: SavedRoot;
  try {
    saved = JSON.parse(text) as SavedRoot;
  } catch (cause) {
    throw await rootFailure(cause);
  }
  const root = await keyOf(saved.privateKey);
  const issuer = await keyOf(saved.issuer?.privateKey);
  const publicKey = encodePublicKey("dev", root.publicKey);
  if (publicKey !== saved.publicKey || typeof saved.issuer.id !== "string") {
    throw await rootFailure();
  }
  return { root, issuer, issuerId: saved.issuer.id, publicKey };
}

export async function devPublicKey(options: { rootFile?: string } = {}): Promise<string> {
  return (await readRoot(options.rootFile)).publicKey;
}

function secondsOf(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export async function devBundle(options: DevBundleOptions): Promise<string> {
  const { root, issuer, issuerId } = await readRoot(options.rootFile);
  const now = Math.floor((options.clock ?? Date.now)() / 1000);
  const iat = options.issuedAt === undefined ? now : secondsOf(options.issuedAt);
  const exp = options.expiresAt === undefined ? iat + MAX_LIFE : secondsOf(options.expiresAt);
  if (exp <= iat || exp - iat > MAX_LIFE) {
    await loadContracts();
    throw invalidConfig("expiresAt");
  }
  const certificate: CertificateClaims = {
    iss: await thumbprint(root.publicKey),
    sub: issuerId,
    aud: options.product,
    mod: "dev",
    cnf: { jwk: publicKeyToJwk(issuer.publicKey) },
    iat: now,
    nbf: now - DAY,
    exp: now + 365 * DAY,
    grace: 30 * DAY,
    cap: ["license.issue"],
    features: ["*"],
    limits: {},
    mdl: MAX_LIFE,
    mac: 1_000_000,
  };
  const claims: LicenseClaims = {
    iss: issuerId,
    aud: options.product,
    sub: options.licenseId ?? "lic_dev",
    jti: `doc_${iat}_${crypto.randomUUID().slice(0, 8)}`,
    mod: "dev",
    cnf: { jkt: options.instance },
    iat,
    nbf: iat - 300,
    exp,
    grace: options.graceSeconds ?? 14 * DAY,
    plan: options.plan ?? "plan_dev",
    cus: options.customer ?? "cus_dev",
    features: options.features ?? [],
    limits: options.limits ?? {},
    term: options.term ?? { kind: "subscription", interval: "P1M" },
    src: options.server ?? DEFAULT_SERVER,
    ...(options.customerName === undefined ? {} : { cus_name: options.customerName }),
    ...(options.contractEndsAt === undefined ? {} : { cte: secondsOf(options.contractEndsAt) }),
    ...(options.metadata === undefined ? {} : { meta: options.metadata as LicenseClaims["meta"] }),
    ...(options.request === undefined ? {} : { req: options.request }),
  };
  return formatBundle({
    leafTyp: "license+jwt",
    certificate: await signCertificate(certificate, root.privateKey),
    leaf: await signLicense(claims, issuer.privateKey),
  });
}
