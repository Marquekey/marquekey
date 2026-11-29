import { GROUP_ORDER, littleEndian } from "../src/composite.ts";

const FIELD_PRIME = 2n ** 255n - 19n;
const SIGN_BIT = 1n << 255n;
const POINT_BYTES = 32;

interface Point {
  x: bigint;
  y: bigint;
}

function toLittleEndian(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let rest = value;
  for (let index = 0; index < length; index++) {
    out[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function mod(value: bigint): bigint {
  return ((value % FIELD_PRIME) + FIELD_PRIME) % FIELD_PRIME;
}

function power(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let square = mod(base);
  for (let rest = exponent; rest > 0n; rest >>= 1n) {
    if (rest & 1n) {
      result = mod(result * square);
    }
    square = mod(square * square);
  }
  return result;
}

function inverse(value: bigint): bigint {
  return power(value, FIELD_PRIME - 2n);
}

const CURVE_D = mod(-121665n * inverse(121666n));
const SQRT_MINUS_ONE = power(2n, (FIELD_PRIME - 1n) / 4n);
const IDENTITY: Point = { x: 0n, y: 1n };

function addPoints(a: Point, b: Point): Point {
  const cross = mod(CURVE_D * a.x * b.x * a.y * b.y);
  return {
    x: mod((a.x * b.y + a.y * b.x) * inverse(1n + cross)),
    y: mod((a.y * b.y + a.x * b.x) * inverse(1n - cross)),
  };
}

function multiply(point: Point, scalar: bigint): Point {
  let result = IDENTITY;
  let addend = point;
  for (let rest = scalar; rest > 0n; rest >>= 1n) {
    if (rest & 1n) {
      result = addPoints(result, addend);
    }
    addend = addPoints(addend, addend);
  }
  return result;
}

function decodeLax(encoded: Uint8Array): Point {
  const value = littleEndian(encoded);
  const y = mod(value & (SIGN_BIT - 1n));
  const square = mod((y * y - 1n) * inverse(CURVE_D * y * y + 1n));
  let x = power(square, (FIELD_PRIME + 3n) / 8n);
  if (mod(x * x) !== square) {
    x = mod(x * SQRT_MINUS_ONE);
  }
  if (mod(x * x) !== square) {
    throw new Error("vectors: encoding is not on the curve");
  }
  const wantsOdd = (value & SIGN_BIT) !== 0n;
  return { x: ((x & 1n) === 1n) === wantsOdd ? x : mod(-x), y };
}

const BASE_POINT = decodeLax(toLittleEndian(mod(4n * inverse(5n)), POINT_BYTES));

async function sha512(...parts: Uint8Array[]): Promise<Uint8Array> {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-512", joined));
}

export const ENCODINGS = {
  identity: toLittleEndian(1n, POINT_BYTES),
  identitySignBit: toLittleEndian(1n | SIGN_BIT, POINT_BYTES),
  identityAboveP: toLittleEndian(FIELD_PRIME + 1n, POINT_BYTES),
  minusOneSignBit: toLittleEndian((FIELD_PRIME - 1n) | SIGN_BIT, POINT_BYTES),
} as const;

export function signatureOf(r: Uint8Array, s: bigint): Uint8Array {
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(toLittleEndian(s, POINT_BYTES), POINT_BYTES);
  return out;
}

export function scalarOf(signature: Uint8Array): bigint {
  return littleEndian(signature.subarray(POINT_BYTES));
}

export function withScalar(signature: Uint8Array, s: bigint): Uint8Array {
  return signatureOf(signature.subarray(0, POINT_BYTES), s);
}

export function universalSignature(): Uint8Array {
  return signatureOf(ENCODINGS.identity, 0n);
}

export async function challengeOf(r: Uint8Array, publicKey: Uint8Array, message: Uint8Array): Promise<bigint> {
  return littleEndian(await sha512(r, publicKey, message)) % GROUP_ORDER;
}

export async function forgeWithR(input: {
  seed: Uint8Array;
  publicKey: Uint8Array;
  r: Uint8Array;
  message: Uint8Array;
}): Promise<Uint8Array> {
  const expanded = (await sha512(input.seed)).subarray(0, POINT_BYTES);
  expanded[0] = (expanded[0] ?? 0) & 248;
  expanded[31] = ((expanded[31] ?? 0) & 127) | 64;
  const challenge = await challengeOf(input.r, input.publicKey, input.message);
  return signatureOf(input.r, (challenge * littleEndian(expanded)) % GROUP_ORDER);
}

export async function holdsWithoutCofactor(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  const r = signature.subarray(0, POINT_BYTES);
  const challenge = await challengeOf(r, publicKey, message);
  const left = multiply(BASE_POINT, scalarOf(signature));
  const right = addPoints(decodeLax(r), multiply(decodeLax(publicKey), challenge));
  return left.x === right.x && left.y === right.y;
}
