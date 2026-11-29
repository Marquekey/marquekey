import { FormatError } from "./verifier-errors.ts";

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64URL_VALUES = new Map([...BASE64URL_ALPHABET].map((char, index) => [char, index]));
const encoder = new TextEncoder();

export function utf8(text: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(text);
}

export function encodeBase64url(bytes: Uint8Array): string {
  let out = "";
  for (let start = 0; start < bytes.length; start += 3) {
    const group = ((bytes[start] ?? 0) << 16) | ((bytes[start + 1] ?? 0) << 8) | (bytes[start + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - start) * 8) / 6));
    for (let index = 0; index < chars; index++) {
      out += BASE64URL_ALPHABET.charAt((group >> (18 - 6 * index)) & 0x3f);
    }
  }
  return out;
}

export function decodeBase64url(text: string): Uint8Array {
  if (text.length % 4 === 1) {
    throw new FormatError("malformed");
  }
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (const char of text) {
    const value = BASE64URL_VALUES.get(char);
    if (value === undefined) {
      throw new FormatError("malformed");
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[written++] = (buffer >> bits) & 0xff;
      buffer &= (1 << bits) - 1;
    }
  }
  if (buffer !== 0) {
    throw new FormatError("malformed");
  }
  return out;
}
