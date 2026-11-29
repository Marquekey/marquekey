import { createHash } from "node:crypto";
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

const IDENTITY_LINE = /^AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}$/;

export interface AgeIdentity {
  identity: string;
  recipient: string;
}

export async function generateAgeIdentity(): Promise<AgeIdentity> {
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

export async function identityFromKeyFile(text: string): Promise<AgeIdentity | null> {
  const line = text
    .split("\n")
    .map((entry) => entry.trim().toUpperCase())
    .find((entry) => IDENTITY_LINE.test(entry));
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
