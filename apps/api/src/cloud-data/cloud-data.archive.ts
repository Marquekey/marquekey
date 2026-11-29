import { createHash, scrypt } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { Decrypter, Encrypter, type Identity, type Stanza } from "age-encryption";
import { z } from "zod";
import { chunksOf, sha256OfFile, webStream } from "../infra/files.ts";
import { entryStream, listTar, type TarEntry, writeTar } from "../instance-backups/instance-backups.tar.ts";

export const EXPORT_FORMAT_VERSION = 1;
export const MANIFEST_FILE = "manifest.json";
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const TABLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const MAX_SCRYPT_LOG_N = 18;
const SCRYPT_LABEL = "age-encryption.org/v1/scrypt";
const SCRYPT_SALT = /^[A-Za-z0-9+/]{21}[AQgw]$/;
const SCRYPT_WORK_FACTOR = /^[1-9][0-9]?$/;
const WRAPPED_KEY_BYTES = 32;

export type SealingKey = { passphrase: string } | { recipient: string };
export type OpeningKey = { passphrase: string } | { identity: string };

const TableEntry = z.strictObject({ rows: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });

const ManifestSchema = z.strictObject({
  formatVersion: z.literal(EXPORT_FORMAT_VERSION),
  kind: z.literal("marquekey-vendor-export"),
  exportId: z.string().max(64),
  vendorId: z.string().max(64),
  vendorSlug: z.string().max(64),
  scope: z.enum(["test", "live", "both"]),
  schemaVersion: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  tables: z.record(z.string().regex(TABLE_NAME), TableEntry),
});

export type ExportManifest = z.infer<typeof ManifestSchema>;

export class ArchiveError extends Error {}

export function tableFile(table: string) {
  return `${table}.jsonl`;
}

export async function tableEntry(path: string): Promise<z.infer<typeof TableEntry>> {
  let rows = 0;
  for await (const chunk of createReadStream(path)) {
    for (const byte of chunk as Buffer) {
      rows += byte === 10 ? 1 : 0;
    }
  }
  return { rows, sha256: await sha256OfFile(path) };
}

function encrypterFor(key: SealingKey) {
  const encrypter = new Encrypter();
  if ("passphrase" in key) {
    encrypter.setPassphrase(key.passphrase);
  } else {
    encrypter.addRecipient(key.recipient);
  }
  return encrypter;
}

function scryptKey(passphrase: string, salt: Uint8Array, logN: number) {
  const cost = 2 ** logN;
  return new Promise<Uint8Array>((resolve, reject) => {
    scrypt(passphrase, salt, 32, { N: cost, r: 8, p: 1, maxmem: 2 * 128 * 8 * cost }, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(new Uint8Array(key));
      }
    });
  });
}

function invalidScryptStanza() {
  return new ArchiveError("the file is not an export of Marquekey, or the key is not its key");
}

function scryptStanzaOf(stanzas: Stanza[]) {
  const stanza = stanzas.find((item) => item.args[0] === "scrypt");
  if (!stanza) {
    return null;
  }
  const [, salt = "", workFactor = ""] = stanza.args;
  const isWellFormed =
    stanzas.length === 1 &&
    stanza.args.length === 3 &&
    SCRYPT_SALT.test(salt) &&
    SCRYPT_WORK_FACTOR.test(workFactor) &&
    stanza.body.length === WRAPPED_KEY_BYTES;
  if (!isWellFormed) {
    throw invalidScryptStanza();
  }
  const logN = Number(workFactor);
  if (logN > MAX_SCRYPT_LOG_N) {
    throw new ArchiveError(`the export is sealed with a scrypt work factor above ${MAX_SCRYPT_LOG_N}`);
  }
  return { salt: Buffer.from(salt, "base64"), logN, body: stanza.body };
}

function passphraseIdentity(passphrase: string): Identity {
  return {
    async unwrapFileKey(stanzas) {
      const stanza = scryptStanzaOf(stanzas);
      if (!stanza) {
        return null;
      }
      const salt = Buffer.concat([Buffer.from(SCRYPT_LABEL), stanza.salt]);
      const key = await scryptKey(passphrase, salt, stanza.logN);
      try {
        return chacha20poly1305(key, new Uint8Array(12)).decrypt(stanza.body);
      } catch {
        return null;
      }
    },
  };
}

function decrypterFor(key: OpeningKey) {
  const decrypter = new Decrypter();
  if ("passphrase" in key) {
    decrypter.addIdentity(passphraseIdentity(key.passphrase));
  } else {
    decrypter.addIdentity(key.identity);
  }
  return decrypter;
}

export async function sealArchive(input: {
  work: string;
  manifest: ExportManifest;
  key: SealingKey;
  target: string;
}): Promise<{ sha256: string; sizeBytes: number }> {
  const manifestPath = join(input.work, MANIFEST_FILE);
  await writeFile(manifestPath, `${JSON.stringify(input.manifest)}\n`, { mode: 0o600 });
  const tarPath = join(input.work, "export.tar");
  const files = [
    { name: MANIFEST_FILE, path: manifestPath },
    ...Object.keys(input.manifest.tables).map((table) => ({
      name: tableFile(table),
      path: join(input.work, tableFile(table)),
    })),
  ];
  await writeTar(tarPath, files, new Date(input.manifest.createdAt));
  const compressed = webStream(createReadStream(tarPath).pipe(createZstdCompress()));
  const encrypted = await encrypterFor(input.key).encrypt(compressed);
  await encrypted.pipeTo(Writable.toWeb(createWriteStream(input.target, { mode: 0o600 })));
  return { sha256: await sha256OfFile(input.target), sizeBytes: (await stat(input.target)).size };
}

export interface OpenedArchive {
  manifest: ExportManifest;
  lines: (table: string) => AsyncGenerator<string>;
}

function lineTooLong() {
  return new ArchiveError("a row of the export is longer than the allowed size");
}

async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  for await (const chunk of chunksOf(stream)) {
    let start = 0;
    for (let end = chunk.indexOf(10, start); end !== -1; end = chunk.indexOf(10, start)) {
      const piece = chunk.subarray(start, end);
      if (pendingBytes + piece.length > MAX_LINE_BYTES) {
        throw lineTooLong();
      }
      yield decoder.decode(pending.length === 0 ? piece : Buffer.concat([...pending, piece]));
      pending = [];
      pendingBytes = 0;
      start = end + 1;
    }
    if (start < chunk.length) {
      pendingBytes += chunk.length - start;
      if (pendingBytes > MAX_LINE_BYTES) {
        throw lineTooLong();
      }
      pending.push(Uint8Array.from(chunk.subarray(start)));
    }
  }
  if (pendingBytes > 0) {
    yield decoder.decode(Buffer.concat(pending));
  }
}

export function rowOf(line: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new ArchiveError("a row of the export is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ArchiveError("a row of the export is not valid JSON");
  }
  return parsed as Record<string, unknown>;
}

class TooLarge extends Error {}

function byteCap(maxBytes: number) {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      callback(total > maxBytes ? new TooLarge() : null, total > maxBytes ? undefined : chunk);
    },
  });
}

async function digestOf(path: string, entry: TarEntry) {
  const hash = createHash("sha256");
  for await (const chunk of chunksOf(entryStream(path, entry))) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function openArchive(
  source: string,
  key: OpeningKey,
  work: string,
  limits: { maxBytes: number },
): Promise<OpenedArchive> {
  const tarPath = join(work, "import.tar");
  try {
    const decrypted = await decrypterFor(key).decrypt(webStream(createReadStream(source)));
    await pipeline(
      Readable.fromWeb(decrypted as never),
      createZstdDecompress(),
      byteCap(limits.maxBytes),
      createWriteStream(tarPath, { mode: 0o600 }),
    );
  } catch (error) {
    if (error instanceof ArchiveError) {
      throw error;
    }
    if (error instanceof TooLarge) {
      throw new ArchiveError("the export unpacks to more than the allowed size");
    }
    throw new ArchiveError("the file is not an export of Marquekey, or the key is not its key");
  }
  const entries = await listTar(tarPath).catch(() => {
    throw new ArchiveError("the file is not an export of Marquekey");
  });
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifestEntry = byName.get(MANIFEST_FILE);
  if (!manifestEntry || manifestEntry.sizeBytes > MAX_MANIFEST_BYTES) {
    throw new ArchiveError("the export has no manifest");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of chunksOf(entryStream(tarPath, manifestEntry))) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks);
  let parsed: ReturnType<typeof ManifestSchema.safeParse>;
  try {
    parsed = ManifestSchema.safeParse(JSON.parse(text.toString("utf8")));
  } catch {
    throw new ArchiveError("the manifest of the export is not valid");
  }
  if (!parsed.success) {
    throw new ArchiveError("the manifest of the export is not valid");
  }
  const manifest = parsed.data;
  for (const [table, expected] of Object.entries(manifest.tables)) {
    const entry = byName.get(tableFile(table));
    if (!entry || (await digestOf(tarPath, entry)) !== expected.sha256) {
      throw new ArchiveError(`the file of ${table} does not match the manifest`);
    }
  }
  return {
    manifest,
    lines: (table) => {
      const entry = byName.get(tableFile(table));
      if (!entry) {
        throw new ArchiveError(`the export has no file for ${table}`);
      }
      return linesOf(entryStream(tarPath, entry));
    },
  };
}
