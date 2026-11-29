import { createHash } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const BITS_PER_SYMBOL = 5;
const SEPARATORS = /[ \t\r\n-]/g;
const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

export function generateActivationCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array((CODE_LENGTH * BITS_PER_SYMBOL) / 8));
  let bits = 0n;
  for (const byte of bytes) {
    bits = (bits << 8n) | BigInt(byte);
  }
  let code = "";
  for (let i = CODE_LENGTH - 1; i >= 0; i--) {
    code += ALPHABET[Number((bits >> BigInt(i * BITS_PER_SYMBOL)) & 31n)];
  }
  return code;
}

export function normalizedActivationCode(code: string): string | null {
  const normalized = code.replace(SEPARATORS, "").toUpperCase();
  return CODE_PATTERN.test(normalized) ? normalized : null;
}

export function displayedActivationCode(normalized: string): string {
  return `${normalized.slice(0, CODE_LENGTH / 2)}-${normalized.slice(CODE_LENGTH / 2)}`;
}

export function activationCodeHash(normalized: string): string {
  return createHash("sha256").update(createHash("sha256").update(normalized).digest()).digest("hex");
}
