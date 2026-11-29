import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { INSTALLER_ENVIRONMENT } from "../infra/config.ts";
import type { DatabaseDumper } from "../infra/database-dump.ts";
import { chunksOf, sha256OfFile } from "../infra/files.ts";
import { decryptBytes, decryptStream, encryptBytes, encryptStream } from "./instance-backups.age.ts";
import {
  BACKUP_FILES,
  BACKUP_FORMAT_VERSION,
  MANIFEST_FILE,
  openManifest,
  type SignedManifest,
  signManifest,
} from "./instance-backups.manifest.ts";
import { entryStream, listTar, type TarEntry, writeTar } from "./instance-backups.tar.ts";

export class BackupArchiveError extends Error {}

const ENV_LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;
const ARCHIVE_ENTRIES = [MANIFEST_FILE, ...BACKUP_FILES].sort();

export function archiveName(backupId: string) {
  return `marquekey-backup-${backupId}.tar`;
}

export function renderEnvironment(environment: Readonly<Record<string, string>>): string {
  return INSTALLER_ENVIRONMENT.flatMap((name) => {
    const value = environment[name];
    if (value === undefined) {
      return [];
    }
    if (/[\r\n\0]/.test(value)) {
      throw new BackupArchiveError(`${name} holds a line break and cannot be saved in secrets.age`);
    }
    return [`${name}=${value}\n`];
  }).join("");
}

export function parseEnvironment(text: string): Record<string, string> {
  const allowed = new Set<string>(INSTALLER_ENVIRONMENT);
  const parsed: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line === "") {
      continue;
    }
    const match = line.match(ENV_LINE);
    if (!match?.[1] || !allowed.has(match[1]) || match[1] in parsed) {
      throw new BackupArchiveError("secrets.age does not hold the environment of an instance");
    }
    parsed[match[1]] = match[2] ?? "";
  }
  if (!parsed.MARQUEKEY_KEK || !parsed.DATABASE_URL) {
    throw new BackupArchiveError("secrets.age does not hold MARQUEKEY_KEK and DATABASE_URL");
  }
  return parsed;
}

export interface BuildInput {
  backupId: string;
  version: string;
  createdAt: Date;
  recipient: string;
  manifestKey: string;
  environment: Readonly<Record<string, string>>;
  databaseUrl: string;
  directory: string;
  dumper: DatabaseDumper;
  dumpTimeoutMs: number;
}

export interface BuiltArchive {
  path: string;
  sizeBytes: number;
  postgresBytes: number;
  manifestSha256: string;
}

async function writeEncryptedDump(input: BuildInput, target: string) {
  const run = input.dumper.dump(input.databaseUrl, input.dumpTimeoutMs);
  const encrypted = await encryptStream(input.recipient, run.stream);
  await Promise.all([encrypted.pipeTo(Writable.toWeb(createWriteStream(target, { mode: 0o600 }))), run.done]);
}

async function fileEntry(path: string) {
  return { sizeBytes: (await stat(path)).size, sha256: await sha256OfFile(path) };
}

export async function buildArchive(input: BuildInput): Promise<BuiltArchive> {
  const work = join(input.directory, `.work-${input.backupId}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true, mode: 0o700 });
  try {
    const dumpPath = join(work, "postgres.dump.age");
    const secretsPath = join(work, "secrets.age");
    const manifestPath = join(work, MANIFEST_FILE);
    await writeEncryptedDump(input, dumpPath);
    await writeFile(secretsPath, await encryptBytes(input.recipient, renderEnvironment(input.environment)), {
      mode: 0o600,
    });
    const manifest = signManifest(input.manifestKey, {
      formatVersion: BACKUP_FORMAT_VERSION,
      kind: "marquekey-instance",
      backupId: input.backupId,
      version: input.version,
      createdAt: input.createdAt.toISOString(),
      recipient: input.recipient,
      files: { "postgres.dump.age": await fileEntry(dumpPath), "secrets.age": await fileEntry(secretsPath) },
    });
    await writeFile(manifestPath, manifest, { mode: 0o600 });
    const path = join(input.directory, archiveName(input.backupId));
    await writeTar(
      path,
      [
        { name: MANIFEST_FILE, path: manifestPath },
        { name: "postgres.dump.age", path: dumpPath },
        { name: "secrets.age", path: secretsPath },
      ],
      input.createdAt,
    );
    return {
      path,
      sizeBytes: (await stat(path)).size,
      postgresBytes: (await stat(dumpPath)).size,
      manifestSha256: createHash("sha256").update(manifest).digest("hex"),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function readEntry(path: string, entry: TarEntry): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of chunksOf(entryStream(path, entry))) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function digestOf(path: string, entry: TarEntry): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of chunksOf(entryStream(path, entry))) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export interface OpenedArchive {
  manifest: SignedManifest;
  environment: Record<string, string>;
  dump: () => Promise<ReadableStream<Uint8Array>>;
}

export async function openArchive(
  path: string,
  identity: string,
  maxManifestBytes = 64 * 1024,
): Promise<OpenedArchive> {
  const invalid = () => new BackupArchiveError("the file is not a backup of this instance, or the key is not its key");
  const entries = await listTar(path).catch(() => {
    throw invalid();
  });
  const names = entries.map((entry) => entry.name).sort();
  if (names.join("|") !== ARCHIVE_ENTRIES.join("|")) {
    throw invalid();
  }
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifestEntry = byName.get(MANIFEST_FILE) as TarEntry;
  if (manifestEntry.sizeBytes > maxManifestBytes) {
    throw invalid();
  }
  const manifest = openManifest(identity, Buffer.from(await readEntry(path, manifestEntry)).toString("utf8"));
  if (!manifest) {
    throw invalid();
  }
  for (const name of BACKUP_FILES) {
    const entry = byName.get(name) as TarEntry;
    const expected = manifest.files[name];
    if (entry.sizeBytes !== expected.sizeBytes || (await digestOf(path, entry)) !== expected.sha256) {
      throw invalid();
    }
  }
  const secrets = await decryptBytes(identity, await readEntry(path, byName.get("secrets.age") as TarEntry)).catch(
    () => {
      throw invalid();
    },
  );
  return {
    manifest,
    environment: parseEnvironment(Buffer.from(secrets).toString("utf8")),
    dump: () => decryptStream(identity, entryStream(path, byName.get("postgres.dump.age") as TarEntry)),
  };
}
