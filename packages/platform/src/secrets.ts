import { createHash } from "node:crypto";
import type { DocumentMode } from "@marquekey/contracts/primitives";
import { KEY_PREFIXES } from "./key-prefixes.ts";

const SECRET_BYTES = 32;

const MODE_BY_PREFIX = new Map<string, DocumentMode>(
  Object.values(KEY_PREFIXES).flatMap((entry) => (entry.mode === null ? [] : [[entry.prefix, entry.mode] as const])),
);

export function parseKeyMode(value: string): DocumentMode | null {
  for (const [prefix, mode] of MODE_BY_PREFIX) {
    if (value.startsWith(prefix)) {
      return mode;
    }
  }
  return null;
}

const SECRET_PREFIX_VALUES = new Set(
  Object.values(KEY_PREFIXES).flatMap((entry) => (entry.secret ? [entry.prefix] : [])),
);

export function generateSecret(prefix: string, bytes = SECRET_BYTES): string {
  if (!SECRET_PREFIX_VALUES.has(prefix)) {
    throw new RangeError(`${prefix} is not a registered secret prefix`);
  }
  const body = Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
  return `${prefix}${body}`;
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const LICENSE_KEY_DIGEST_BYTES = 32;

export function hashLicenseKeyLkh(lkh: string): string | null {
  const digest = Buffer.from(lkh, "base64url");
  if (digest.length !== LICENSE_KEY_DIGEST_BYTES) {
    return null;
  }
  return createHash("sha256").update(digest).digest("hex");
}

export function hashLicenseKey(key: string): string {
  return createHash("sha256").update(createHash("sha256").update(key).digest()).digest("hex");
}
