import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { dataExports, dataImports } from "@marquekey/db/cloud-data";
import { z } from "zod";
import type { Deps } from "../infra/context.ts";
import {
  IDENTITY_FORMAT,
  isClassicAgeKey,
  NOT_CLASSIC_AGE_KEY,
  RECIPIENT_FORMAT,
  RECIPIENT_LENGTH,
} from "../instance-backups/instance-backups.age.ts";
import type { OpeningKey, SealingKey } from "./cloud-data.archive.ts";

export type ExportRow = typeof dataExports.$inferSelect;
export type ImportRow = typeof dataImports.$inferSelect;

export const PASSPHRASE = z.string().min(12).max(200);
export const RECIPIENT = z
  .string()
  .length(RECIPIENT_LENGTH)
  .regex(RECIPIENT_FORMAT)
  .refine((value) => !isClassicAgeKey(value), NOT_CLASSIC_AGE_KEY);
export const IDENTITY = z
  .string()
  .trim()
  .regex(IDENTITY_FORMAT)
  .refine((value) => !isClassicAgeKey(value), NOT_CLASSIC_AGE_KEY);

const StoredKey = z.union([z.strictObject({ passphrase: PASSPHRASE }), z.strictObject({ recipient: RECIPIENT })]);

export function sealingKeyOf(input: { passphrase?: string | undefined; recipient?: string | undefined }): SealingKey {
  return StoredKey.parse(
    input.passphrase === undefined ? { recipient: input.recipient } : { passphrase: input.passphrase },
  );
}

export function parseStoredKey(text: string): SealingKey {
  return StoredKey.parse(JSON.parse(text));
}

export function openingKeyOf(input: {
  passphrase?: string | undefined;
  identity?: string | undefined;
}): OpeningKey | null {
  if (input.passphrase !== undefined && input.identity === undefined) {
    return { passphrase: input.passphrase };
  }
  if (input.identity !== undefined && input.passphrase === undefined) {
    return { identity: input.identity };
  }
  return null;
}

export function exportKeyAad(exportId: string) {
  return `data_exports.key_enc:${exportId}`;
}

export function vendorDirectory(deps: Pick<Deps, "exports">, vendorId: string) {
  return join(deps.exports.directory, vendorId);
}

const WORK_PREFIX = ".work-";

export function workDirectory(deps: Pick<Deps, "exports">, vendorId: string, name: string) {
  return join(vendorDirectory(deps, vendorId), `${WORK_PREFIX}${name}`);
}

export async function sweepWorkDirectories(deps: Pick<Deps, "exports">, olderThan: Date) {
  const vendors = await readdir(deps.exports.directory, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const vendor of vendors.filter((entry) => entry.isDirectory())) {
    const directory = join(deps.exports.directory, vendor.name);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.filter((item) => item.isDirectory() && item.name.startsWith(WORK_PREFIX))) {
      const path = join(directory, entry.name);
      const info = await stat(path).catch(() => null);
      if (info && info.mtime <= olderThan) {
        await rm(path, { recursive: true, force: true });
        removed += 1;
      }
    }
  }
  return removed;
}

export function exportKey(vendorId: string, attempt: string) {
  return `${vendorId}/${attempt}.tar.zst.age`;
}

export function importKey(vendorId: string, importId: string) {
  return `${vendorId}/${importId}.age`;
}

export function snapshotKey(vendorId: string, importId: string) {
  return `${vendorId}/${importId}.json`;
}

export function exportView(row: ExportRow) {
  return {
    id: row.id,
    status: row.status,
    scope: row.scope,
    sha256: row.sha256,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function importView(row: ImportRow) {
  return {
    id: row.id,
    source: row.source,
    scope: row.scope,
    status: row.status,
    report: row.report ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}
