import { FormatError } from "./verifier-errors.ts";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const VALUES = new Map([...ALPHABET].map((char, index) => [char, index]));
const BASE = 45;
const PAIR_MAX = 0xffff;
const BYTE_MAX = 0xff;

function fail(): never {
  throw new FormatError("malformed");
}

export function encodeBase45(bytes: Uint8Array): string {
  let out = "";
  for (let start = 0; start < bytes.length; start += 2) {
    const isPair = start + 1 < bytes.length;
    let value = isPair ? (bytes[start] ?? 0) * 256 + (bytes[start + 1] ?? 0) : (bytes[start] ?? 0);
    for (let digit = 0; digit < (isPair ? 3 : 2); digit++) {
      out += ALPHABET.charAt(value % BASE);
      value = Math.floor(value / BASE);
    }
  }
  return out;
}

export function decodeBase45(text: string): Uint8Array {
  if (text.length % 3 === 1) {
    fail();
  }
  const out = new Uint8Array(Math.floor(text.length / 3) * 2 + (text.length % 3 === 2 ? 1 : 0));
  let written = 0;
  for (let start = 0; start < text.length; start += 3) {
    const chunk = text.slice(start, start + 3);
    const value = [...chunk].reduceRight((total, char) => total * BASE + (VALUES.get(char) ?? fail()), 0);
    if (chunk.length === 2) {
      out[written++] = value <= BYTE_MAX ? value : fail();
      continue;
    }
    if (value > PAIR_MAX) {
      fail();
    }
    out[written++] = value >> 8;
    out[written++] = value & BYTE_MAX;
  }
  return out;
}
