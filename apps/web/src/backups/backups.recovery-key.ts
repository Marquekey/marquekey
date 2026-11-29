const MANIFEST_KEY_LABEL = "marquekey-instance-backup-manifest-key";
const IDENTITY_LINE = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/;

export interface NewRecoveryKey {
  identity: string;
  recipient: string;
}

export async function newRecoveryKey(): Promise<NewRecoveryKey> {
  const { generateHybridIdentity, identityToRecipient } = await import("age-encryption");
  const identity = await generateHybridIdentity();
  return { identity, recipient: await identityToRecipient(identity) };
}

export function identityLine(text: string): string | null {
  return (
    text
      .split("\n")
      .map((line) => line.trim().toUpperCase())
      .find((line) => IDENTITY_LINE.test(line)) ?? null
  );
}

export async function manifestKeyOf(identity: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(identity), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(MANIFEST_KEY_LABEL)));
}

export function keyFileOf(key: NewRecoveryKey, origin: string, createdAt: Date): string {
  return [
    "# Recovery key of the Marquekey instance: it opens the backups of the instance.",
    `# Instance: ${origin}`,
    `# Created: ${createdAt.toISOString()}`,
    `# Public key: ${key.recipient}`,
    key.identity,
    "",
  ].join("\n");
}

const MANIFEST_MESSAGE_LABEL = "marquekey-instance-backup-manifest";
const MANIFEST_FILES = ["postgres.dump.age", "secrets.age"] as const;

interface ManifestFile {
  sizeBytes: number;
  sha256: string;
}

interface Manifest {
  formatVersion: number;
  kind: string;
  backupId: string;
  version: string;
  createdAt: string;
  recipient: string;
  files: Record<(typeof MANIFEST_FILES)[number], ManifestFile>;
  mac: string;
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array((text.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
}

export type ManifestCheck = { isValid: true; backupId: string; createdAt: string } | { isValid: false };

export async function checkManifest(identity: string, text: string): Promise<ManifestCheck> {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(text) as Manifest;
  } catch {
    return { isValid: false };
  }
  if (!manifest?.files || typeof manifest.mac !== "string" || !/^[0-9a-f]{64}$/.test(manifest.mac)) {
    return { isValid: false };
  }
  const message = [
    MANIFEST_MESSAGE_LABEL,
    `formatVersion=${manifest.formatVersion}`,
    `kind=${manifest.kind}`,
    `backupId=${manifest.backupId}`,
    `version=${manifest.version}`,
    `createdAt=${manifest.createdAt}`,
    `recipient=${manifest.recipient}`,
    ...MANIFEST_FILES.map((name) => `file=${name} ${manifest.files[name]?.sizeBytes} ${manifest.files[name]?.sha256}`),
  ].join("\n");
  const key = await crypto.subtle.importKey(
    "raw",
    fromHex(await manifestKeyOf(identity)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const isValid = await crypto.subtle.verify("HMAC", key, fromHex(manifest.mac), new TextEncoder().encode(message));
  return isValid ? { isValid: true, backupId: manifest.backupId, createdAt: manifest.createdAt } : { isValid: false };
}
