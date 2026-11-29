import {
  type ArtifactManifestInput,
  type CertificateClaims,
  encodePublicKey,
  formatBundle,
  type LicenseClaims,
  ONLINE_NBF_BACKDATE_SECONDS,
  publicKeyToJwk,
  signArtifactManifest,
  signCertificate,
  signLicense,
  signRevocation,
  type Term,
  thumbprint,
} from "@marquekey/format/sign";

const DAY = 86_400;
const DOCUMENT_LIFE = 30 * DAY;
const DOCUMENT_GRACE = 14 * DAY;
const DEFAULT_SOURCE = "http://127.0.0.1";
const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type TestMode = "test" | "live";

export interface TestSignerOptions {
  product: string;
  mode?: TestMode;
  clock?: () => number;
}

export interface TestLicense {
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
}

export interface TestManifest {
  release: string;
  slug: string;
  channel: string;
  version: string;
  publishedAt: number;
  issuedAt?: number;
  expiresAt?: number;
  files: { path: string; size: number; sha256: string }[];
}

export interface TestDocument extends TestLicense {
  instance: string;
  server?: string;
  request?: string;
}

interface KeyPair {
  privateKey: CryptoKey;
  publicKey: Uint8Array;
}

async function generateKey(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    privateKey: pair.privateKey,
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  };
}

export function randomId(prefix: string): string {
  const random = crypto.getRandomValues(new Uint8Array(25));
  return `${prefix}_0${[...random].map((byte) => ULID_ALPHABET[byte % 32]).join("")}`;
}

function secondsOf(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export class TestSigner {
  readonly product: string;
  readonly mode: TestMode;
  readonly #root: KeyPair;
  readonly #rootKid: string;
  readonly #clock: () => number;
  #issuer: { key: KeyPair; sub: string; certificate: string };

  private constructor(options: Required<TestSignerOptions>, root: KeyPair, rootKid: string) {
    this.product = options.product;
    this.mode = options.mode;
    this.#clock = options.clock;
    this.#root = root;
    this.#rootKid = rootKid;
    this.#issuer = { key: root, sub: "", certificate: "" };
  }

  static async create(options: TestSignerOptions): Promise<TestSigner> {
    const root = await generateKey();
    const signer = new TestSigner(
      { mode: "test", clock: Date.now, ...options },
      root,
      await thumbprint(root.publicKey),
    );
    await signer.rotateIssuer();
    return signer;
  }

  get publicKey(): string {
    return encodePublicKey(this.mode, this.#root.publicKey);
  }

  get issuer(): string {
    return this.#issuer.sub;
  }

  get #now(): number {
    return Math.floor(this.#clock() / 1000);
  }

  async rotateIssuer(sub: string = randomId("iss")): Promise<void> {
    const key = await generateKey();
    const now = this.#now;
    const claims: CertificateClaims = {
      iss: this.#rootKid,
      sub,
      aud: this.product,
      mod: this.mode,
      cnf: { jwk: publicKeyToJwk(key.publicKey) },
      iat: now - 10 * DAY,
      nbf: now - 10 * DAY,
      exp: now + 365 * DAY,
      grace: 60 * DAY,
      cap: ["license.issue", "artifact.sign"],
      features: ["*"],
      limits: {},
      mdl: 400 * DAY,
      mac: 1_000_000,
    };
    this.#issuer = { key, sub, certificate: await signCertificate(claims, this.#root.privateKey) };
  }

  async revokeIssuers(subs: string[], options: { seq: number; at?: Date }): Promise<string> {
    const at = options.at === undefined ? this.#now : secondsOf(options.at);
    return signRevocation(
      {
        iss: this.#rootKid,
        aud: this.product,
        mod: this.mode,
        iat: at,
        seq: options.seq,
        revoked: subs.map((kid) => ({ kid, at })),
      },
      this.#root.privateKey,
    );
  }

  async signManifest(manifest: TestManifest): Promise<string> {
    const iat = manifest.issuedAt ?? this.#now;
    const claims: ArtifactManifestInput = {
      iss: this.#issuer.sub,
      aud: this.product,
      mod: this.mode,
      sub: manifest.release,
      name: manifest.slug,
      iat,
      exp: manifest.expiresAt ?? iat + DOCUMENT_LIFE,
      version: manifest.version,
      channel: manifest.channel,
      pub: manifest.publishedAt,
      files: manifest.files,
    };
    return formatBundle({
      leafTyp: "artifact-manifest+jwt",
      certificate: this.#issuer.certificate,
      leaf: await signArtifactManifest(claims, this.#issuer.key.privateKey),
    });
  }

  async signLicense(document: TestDocument): Promise<string> {
    const iat = document.issuedAt === undefined ? this.#now : secondsOf(document.issuedAt);
    const claims: LicenseClaims = {
      iss: this.#issuer.sub,
      aud: this.product,
      sub: document.licenseId ?? "lic_test",
      jti: randomId("doc"),
      mod: this.mode,
      cnf: { jkt: document.instance },
      iat,
      nbf: iat - ONLINE_NBF_BACKDATE_SECONDS,
      exp: document.expiresAt === undefined ? iat + DOCUMENT_LIFE : secondsOf(document.expiresAt),
      grace: document.graceSeconds ?? DOCUMENT_GRACE,
      plan: document.plan ?? "plan_test",
      cus: document.customer ?? "cus_test",
      features: document.features ?? [],
      limits: document.limits ?? {},
      term: document.term ?? { kind: "subscription", interval: "P1M" },
      src: document.server ?? DEFAULT_SOURCE,
      ...(document.customerName === undefined ? {} : { cus_name: document.customerName }),
      ...(document.contractEndsAt === undefined ? {} : { cte: secondsOf(document.contractEndsAt) }),
      ...(document.metadata === undefined ? {} : { meta: document.metadata as LicenseClaims["meta"] }),
      ...(document.request === undefined ? {} : { req: document.request }),
    };
    return formatBundle({
      leafTyp: "license+jwt",
      certificate: this.#issuer.certificate,
      leaf: await signLicense(claims, this.#issuer.key.privateKey),
    });
  }
}
