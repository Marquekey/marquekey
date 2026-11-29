import type { Db, Tx } from "@marquekey/db";
import { instanceKek } from "@marquekey/db/instance";
import { vendorKek } from "@marquekey/db/vendors";
import { and, eq } from "drizzle-orm";
import { b64urlDecode, b64urlEncode } from "./encoding.ts";
import { readSettings } from "./settings.ts";

export type Executor = Db | Tx;

export type SecretScope = { vendorId: string } | "instance";

interface DataKeyRow {
  version: number;
  wrappedDek: string;
}

interface CachedDataKey {
  key: Promise<CryptoKey>;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const WRAPPED = "v1";
const SEALED = "v2";
const VERSION = /^[1-9][0-9]{0,8}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function importKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (raw.length !== KEY_BYTES) {
    throw new Error("a key must be 32 bytes");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encrypt(key: CryptoKey, plaintext: Uint8Array<ArrayBuffer>, aad: string) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    key,
    plaintext,
  );
  return `${b64urlEncode(iv)}.${b64urlEncode(ciphertext)}`;
}

async function decrypt(key: CryptoKey, iv: string, ciphertext: string, aad: string) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64urlDecode(iv), additionalData: encoder.encode(aad) },
    key,
    b64urlDecode(ciphertext),
  );
  return new Uint8Array(plaintext);
}

export class SecretUnavailableError extends Error {}

function unsupported(): Error {
  return new SecretUnavailableError("unsupported secret envelope");
}

async function cryptographic<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw error instanceof SecretUnavailableError ? error : new SecretUnavailableError(String(error));
  }
}

export function dataKeyAad(scope: SecretScope, version: number): string {
  return scope === "instance" ? `instance_kek:${version}` : `vendor_kek:${scope.vendorId}:${version}`;
}

export class KeyEncryptionKeys {
  private readonly current: Promise<CryptoKey>;
  private readonly previous: Promise<CryptoKey> | null;

  constructor(currentBase64: string, previousBase64?: string) {
    this.current = importKey(new Uint8Array(Buffer.from(currentBase64, "base64")));
    this.previous = previousBase64 ? importKey(new Uint8Array(Buffer.from(previousBase64, "base64"))) : null;
  }

  get hasPrevious(): boolean {
    return this.previous !== null;
  }

  async wrap(plaintext: Uint8Array<ArrayBuffer>, aad: string): Promise<string> {
    return `${WRAPPED}.${await encrypt(await this.current, plaintext, aad)}`;
  }

  async unwrap(sealed: string, aad: string, options: { currentOnly?: boolean } = {}): Promise<Uint8Array> {
    const [version, iv, ciphertext, ...rest] = sealed.split(".");
    if (version !== WRAPPED || !iv || !ciphertext || rest.length > 0) {
      throw unsupported();
    }
    try {
      return await decrypt(await this.current, iv, ciphertext, aad);
    } catch (error) {
      if (!this.previous || options.currentOnly) {
        throw error;
      }
      return decrypt(await this.previous, iv, ciphertext, aad);
    }
  }
}

async function dataKeyRow(db: Executor, scope: SecretScope, version: number | "active") {
  if (scope === "instance") {
    const [row] = await db
      .select({ version: instanceKek.version, wrappedDek: instanceKek.wrappedDek })
      .from(instanceKek)
      .where(version === "active" ? eq(instanceKek.status, "active") : eq(instanceKek.version, version));
    return row ?? null;
  }
  const [row] = await db
    .select({ version: vendorKek.version, wrappedDek: vendorKek.wrappedDek })
    .from(vendorKek)
    .where(
      and(
        eq(vendorKek.vendorId, scope.vendorId),
        version === "active" ? eq(vendorKek.status, "active") : eq(vendorKek.version, version),
      ),
    );
  return row ?? null;
}

export async function insertDataKey(db: Executor, scope: SecretScope, version: number, wrappedDek: string, at: Date) {
  if (scope === "instance") {
    await db.insert(instanceKek).values({ version, wrappedDek, status: "active", createdAt: at }).onConflictDoNothing();
    return;
  }
  await db
    .insert(vendorKek)
    .values({ vendorId: scope.vendorId, version, wrappedDek, status: "active", createdAt: at })
    .onConflictDoNothing();
}

export class SecretBox {
  private readonly keks: KeyEncryptionKeys;
  private readonly unwrapped = new Map<string, CachedDataKey>();
  private readonly expiries = new Map<string, number>();
  private readonly now: () => Date;
  private latest = Number.NEGATIVE_INFINITY;
  private lifetime = Number.POSITIVE_INFINITY;

  constructor(keks: KeyEncryptionKeys, now: () => Date) {
    this.keks = keks;
    this.now = now;
  }

  private async dataKey(db: Executor, scope: SecretScope, row: DataKeyRow): Promise<CryptoKey> {
    const aad = dataKeyAad(scope, row.version);
    const cacheKey = `${aad}|${row.wrappedDek}`;
    const at = this.now().getTime();
    if (at < this.latest) {
      this.unwrapped.clear();
      this.expiries.clear();
    }
    this.latest = at;
    for (const [key, expiresAt] of this.expiries) {
      if (expiresAt > at) {
        break;
      }
      this.drop(key);
    }
    const cached = this.unwrapped.get(cacheKey);
    this.unwrapped.delete(cacheKey);
    if (cached && (this.expiries.get(cacheKey) ?? 0) > at) {
      this.unwrapped.set(cacheKey, cached);
      return cached.key;
    }
    this.expiries.delete(cacheKey);
    const limits = await readSettings(db, ["secrets.dataKeyCacheSize", "cloud.kek.dekCacheSeconds"]);
    for (const oldest of this.unwrapped.keys()) {
      if (this.unwrapped.size < limits["secrets.dataKeyCacheSize"]) {
        break;
      }
      this.drop(oldest);
    }
    const key = cryptographic(this.keks.unwrap(row.wrappedDek, aad).then((raw) => importKey(new Uint8Array(raw))));
    const entry = { key };
    const lifetime = limits["cloud.kek.dekCacheSeconds"] * 1000;
    const expiresAt = at + lifetime;
    if (lifetime < this.lifetime) {
      for (const [other, otherExpiresAt] of this.expiries) {
        this.expiries.set(other, Math.min(otherExpiresAt, expiresAt));
      }
    }
    this.lifetime = lifetime;
    this.unwrapped.set(cacheKey, entry);
    this.expiries.set(cacheKey, expiresAt);
    key.catch(() => {
      if (this.unwrapped.get(cacheKey) === entry) {
        this.drop(cacheKey);
      }
    });
    return key;
  }

  private drop(cacheKey: string): void {
    this.unwrapped.delete(cacheKey);
    this.expiries.delete(cacheKey);
  }

  forget(scope: SecretScope): void {
    const prefix = dataKeyAad(scope, 0).slice(0, -1);
    for (const cacheKey of [...this.unwrapped.keys()]) {
      if (cacheKey.startsWith(prefix)) {
        this.drop(cacheKey);
      }
    }
  }

  private async activeDataKey(db: Executor, scope: SecretScope): Promise<DataKeyRow> {
    const existing = await dataKeyRow(db, scope, "active");
    if (existing) {
      return existing;
    }
    const dek = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
    await insertDataKey(db, scope, 1, await this.keks.wrap(dek, dataKeyAad(scope, 1)), this.now());
    const created = await dataKeyRow(db, scope, "active");
    if (!created) {
      throw new Error("the data key has no active version");
    }
    return created;
  }

  async seal(db: Executor, scope: SecretScope, plaintext: string, aad: string): Promise<string> {
    const row = await this.activeDataKey(db, scope);
    const key = await this.dataKey(db, scope, row);
    return `${SEALED}.${row.version}.${await encrypt(key, encoder.encode(plaintext), aad)}`;
  }

  async open(db: Executor, scope: SecretScope, sealed: string, aad: string): Promise<string> {
    return this.openWith(db, scope, sealed, aad, (version) => dataKeyRow(db, scope, version));
  }

  opener(db: Executor, scope: SecretScope): (sealed: string, aad: string) => Promise<string> {
    const rows = new Map<number, Promise<DataKeyRow | null>>();
    const rowOf = (version: number) => {
      const known = rows.get(version) ?? dataKeyRow(db, scope, version);
      rows.set(version, known);
      return known;
    };
    return (sealed, aad) => this.openWith(db, scope, sealed, aad, rowOf);
  }

  private async openWith(
    db: Executor,
    scope: SecretScope,
    sealed: string,
    aad: string,
    rowOf: (version: number) => Promise<DataKeyRow | null>,
  ): Promise<string> {
    const parts = sealed.split(".");
    const [envelope, version = "", iv, ciphertext, ...rest] = parts;
    if (envelope !== SEALED || !VERSION.test(version) || !iv || !ciphertext || rest.length > 0) {
      throw unsupported();
    }
    const row = await rowOf(Number(version));
    if (!row) {
      throw new SecretUnavailableError("the data key of this secret does not exist");
    }
    return decoder.decode(await cryptographic(decrypt(await this.dataKey(db, scope, row), iv, ciphertext, aad)));
  }
}
