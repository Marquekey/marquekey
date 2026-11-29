import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { RECIPIENT_FORMAT, RECIPIENT_LENGTH } from "./instance-backups.age.ts";

export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_FILES = ["postgres.dump.age", "secrets.age"] as const;
export const MANIFEST_FILE = "manifest.json";

const MANIFEST_KEY_LABEL = "marquekey-instance-backup-manifest-key";
const MANIFEST_MESSAGE_LABEL = "marquekey-instance-backup-manifest";

const Word = z.string().regex(/^[\x21-\x7e]{1,200}$/);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

const FileEntry = z.object({ sizeBytes: z.number().int().nonnegative(), sha256: Sha256 }).strict();

const ManifestSchema = z
  .object({
    formatVersion: z.literal(BACKUP_FORMAT_VERSION),
    kind: z.literal("marquekey-instance"),
    backupId: Word,
    version: Word,
    createdAt: z.iso.datetime(),
    recipient: z.string().length(RECIPIENT_LENGTH).regex(RECIPIENT_FORMAT),
    files: z.object({ "postgres.dump.age": FileEntry, "secrets.age": FileEntry }).strict(),
    mac: Sha256,
  })
  .strict();

export type BackupManifest = Omit<z.infer<typeof ManifestSchema>, "mac">;
export type SignedManifest = z.infer<typeof ManifestSchema>;

export function manifestKeyFrom(identity: string): string {
  return createHmac("sha256", identity).update(MANIFEST_KEY_LABEL).digest("hex");
}

export function manifestMac(manifestKey: string, manifest: BackupManifest): string {
  const files = BACKUP_FILES.map(
    (name) => `file=${name} ${manifest.files[name].sizeBytes} ${manifest.files[name].sha256}`,
  );
  const message = [
    MANIFEST_MESSAGE_LABEL,
    `formatVersion=${manifest.formatVersion}`,
    `kind=${manifest.kind}`,
    `backupId=${manifest.backupId}`,
    `version=${manifest.version}`,
    `createdAt=${manifest.createdAt}`,
    `recipient=${manifest.recipient}`,
    ...files,
  ].join("\n");
  return createHmac("sha256", Buffer.from(manifestKey, "hex")).update(message).digest("hex");
}

export function signManifest(manifestKey: string, manifest: BackupManifest): string {
  return `${JSON.stringify({ ...manifest, mac: manifestMac(manifestKey, manifest) }, null, 2)}\n`;
}

export function openManifest(identity: string, text: string): SignedManifest | null {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = ManifestSchema.safeParse(content);
  if (!parsed.success) {
    return null;
  }
  const { mac, ...manifest } = parsed.data;
  const expected = Buffer.from(manifestMac(manifestKeyFrom(identity), manifest), "hex");
  return timingSafeEqual(expected, Buffer.from(mac, "hex")) ? parsed.data : null;
}
