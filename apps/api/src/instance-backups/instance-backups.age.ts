import { createHash } from "node:crypto";
import { AGE_RECIPIENT_LENGTH, AGE_RECIPIENT_PATTERN } from "@marquekey/db/instance-backups";
import { defineMessage } from "@marquekey/i18n";
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";

export const IDENTITY_FORMAT = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/;
export const RECIPIENT_FORMAT = new RegExp(AGE_RECIPIENT_PATTERN);
export const RECIPIENT_LENGTH = AGE_RECIPIENT_LENGTH;
export const EXAMPLE_RECIPIENT = `age1pq1${"q".repeat(RECIPIENT_LENGTH - "age1pq1".length)}`;

const CLASSIC_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;
const CLASSIC_IDENTITY = /^AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}$/;

export function isClassicAgeKey(text: string): boolean {
  const key = text.trim();
  return CLASSIC_RECIPIENT.test(key) || CLASSIC_IDENTITY.test(key.toUpperCase());
}

export const NOT_CLASSIC_AGE_KEY = {
  message: defineMessage("is a classic age key, not the post-quantum one").id,
  params: { errorCode: "wrong_recovery_key" },
} as const;

export interface AgeIdentity {
  identity: string;
  recipient: string;
}

export async function generateAgeIdentity(): Promise<AgeIdentity> {
  const identity = await generateHybridIdentity();
  return { identity, recipient: await identityToRecipient(identity) };
}

export async function identityFromKeyFile(text: string): Promise<AgeIdentity | null> {
  const line = text
    .split("\n")
    .map((entry) => entry.trim().toUpperCase())
    .find((entry) => IDENTITY_FORMAT.test(entry));
  if (!line) {
    return null;
  }
  try {
    return { identity: line, recipient: await identityToRecipient(line) };
  } catch {
    return null;
  }
}

export function recoveryKeyFingerprint(recipient: string): string {
  const digest = createHash("sha256").update(recipient).digest().subarray(0, 16);
  return `SHA256:${digest.toString("base64").replace(/=+$/, "")}`;
}

function encrypterFor(recipient: string): Encrypter {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter;
}

function decrypterFor(identity: string): Decrypter {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return decrypter;
}

export function encryptBytes(recipient: string, plaintext: Uint8Array | string): Promise<Uint8Array> {
  return encrypterFor(recipient).encrypt(plaintext);
}

export function encryptStream(
  recipient: string,
  plaintext: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  return encrypterFor(recipient).encrypt(plaintext);
}

export function decryptBytes(identity: string, ciphertext: Uint8Array): Promise<Uint8Array> {
  return decrypterFor(identity).decrypt(ciphertext);
}

export function decryptStream(
  identity: string,
  ciphertext: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  return decrypterFor(identity).decrypt(ciphertext);
}
