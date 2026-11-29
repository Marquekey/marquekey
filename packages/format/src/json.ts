import { utf8 } from "./encoding.ts";
import { FormatError } from "./verifier-errors.ts";

export class JsonNumber {
  readonly lexeme: string;

  constructor(lexeme: string) {
    this.lexeme = lexeme;
  }
}

export type JsonValue = null | boolean | number | string | JsonNumber | JsonValue[] | JsonObject;

export type JsonObject = { [key: string]: JsonValue };

const RAW_BYTES = Symbol("rawBytes");

const MAX_DEPTH = 64;

interface Cursor {
  text: string;
  pos: number;
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const CANONICAL_INTEGER = /^(?:0|[1-9][0-9]*)$/;
const INTEGER_LEXEME = /^-?(?:0|[1-9][0-9]*)$/;
const HEX4 = /^[0-9A-Fa-f]{4}$/;
const SIMPLE_ESCAPES = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);
const LITERALS: [string, JsonValue][] = [
  ["true", true],
  ["false", false],
  ["null", null],
];

export function utf8Length(text: string): number {
  return utf8(text).length;
}

export function rawBytesOf(value: JsonObject): number {
  const tagged = (value as { [RAW_BYTES]?: number })[RAW_BYTES];
  return tagged ?? utf8Length(JSON.stringify(value));
}

function fail(): never {
  throw new FormatError("malformed");
}

export function parseJson(bytes: Uint8Array): JsonValue {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail();
  }
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    fail();
  }
  const cursor: Cursor = { text, pos: 0 };
  const value = readValue(cursor, 0);
  skipWhitespace(cursor);
  if (cursor.pos !== cursor.text.length) {
    fail();
  }
  return value;
}

function skipWhitespace(cursor: Cursor) {
  while (cursor.pos < cursor.text.length) {
    const code = cursor.text.charCodeAt(cursor.pos);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return;
    }
    cursor.pos++;
  }
}

function readValue(cursor: Cursor, depth: number): JsonValue {
  skipWhitespace(cursor);
  const first = cursor.text[cursor.pos];
  if (first === "{") {
    return readObject(cursor, depth + 1);
  }
  if (first === "[") {
    return readArray(cursor, depth + 1);
  }
  if (first === '"') {
    return readString(cursor);
  }
  for (const [word, value] of LITERALS) {
    if (cursor.text.startsWith(word, cursor.pos)) {
      cursor.pos += word.length;
      return value;
    }
  }
  return readNumber(cursor);
}

function readObject(cursor: Cursor, depth: number): JsonObject {
  if (depth > MAX_DEPTH) {
    fail();
  }
  const start = cursor.pos;
  cursor.pos++;
  const result: JsonObject = {};
  const seen = new Set<string>();
  skipWhitespace(cursor);
  if (cursor.text[cursor.pos] === "}") {
    cursor.pos++;
    return tagRawBytes(result, cursor, start);
  }
  for (;;) {
    skipWhitespace(cursor);
    if (cursor.text[cursor.pos] !== '"') {
      fail();
    }
    const key = readString(cursor);
    if (seen.has(key)) {
      fail();
    }
    seen.add(key);
    skipWhitespace(cursor);
    if (cursor.text[cursor.pos++] !== ":") {
      fail();
    }
    const value = readValue(cursor, depth);
    Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    skipWhitespace(cursor);
    const next = cursor.text[cursor.pos++];
    if (next === "}") {
      return tagRawBytes(result, cursor, start);
    }
    if (next !== ",") {
      fail();
    }
  }
}

function tagRawBytes(result: JsonObject, cursor: Cursor, start: number): JsonObject {
  Object.defineProperty(result, RAW_BYTES, { value: utf8Length(cursor.text.slice(start, cursor.pos)) });
  return result;
}

function readArray(cursor: Cursor, depth: number): JsonValue[] {
  if (depth > MAX_DEPTH) {
    fail();
  }
  cursor.pos++;
  const result: JsonValue[] = [];
  skipWhitespace(cursor);
  if (cursor.text[cursor.pos] === "]") {
    cursor.pos++;
    return result;
  }
  for (;;) {
    result.push(readValue(cursor, depth));
    skipWhitespace(cursor);
    const next = cursor.text[cursor.pos++];
    if (next === "]") {
      return result;
    }
    if (next !== ",") {
      fail();
    }
  }
}

function readString(cursor: Cursor): string {
  cursor.pos++;
  let out = "";
  let runStart = cursor.pos;
  for (;;) {
    if (cursor.pos >= cursor.text.length) {
      fail();
    }
    const code = cursor.text.charCodeAt(cursor.pos);
    if (code === 0x22) {
      out += cursor.text.slice(runStart, cursor.pos);
      cursor.pos++;
      return out;
    }
    if (code < 0x20) {
      fail();
    }
    if (code !== 0x5c) {
      cursor.pos++;
      continue;
    }
    out += cursor.text.slice(runStart, cursor.pos) + readEscape(cursor);
    runStart = cursor.pos;
  }
}

function readEscape(cursor: Cursor): string {
  const marker = cursor.text[cursor.pos + 1] ?? "";
  if (marker !== "u") {
    const simple = SIMPLE_ESCAPES.get(marker);
    if (simple === undefined) {
      fail();
    }
    cursor.pos += 2;
    return simple;
  }
  const unit = readHex4(cursor.text, cursor.pos + 2);
  cursor.pos += 6;
  if (unit >= 0xdc00 && unit <= 0xdfff) {
    fail();
  }
  if (unit < 0xd800 || unit > 0xdbff) {
    return String.fromCharCode(unit);
  }
  if (cursor.text[cursor.pos] !== "\\" || cursor.text[cursor.pos + 1] !== "u") {
    fail();
  }
  const low = readHex4(cursor.text, cursor.pos + 2);
  if (low < 0xdc00 || low > 0xdfff) {
    fail();
  }
  cursor.pos += 6;
  return String.fromCharCode(unit, low);
}

function readHex4(text: string, at: number): number {
  const hex = text.slice(at, at + 4);
  if (!HEX4.test(hex)) {
    fail();
  }
  return Number.parseInt(hex, 16);
}

function readNumber(cursor: Cursor): JsonValue {
  NUMBER.lastIndex = cursor.pos;
  const lexeme = NUMBER.exec(cursor.text)?.[0];
  if (lexeme === undefined) {
    fail();
  }
  cursor.pos += lexeme.length;
  if (CANONICAL_INTEGER.test(lexeme) && Number(lexeme) <= Number.MAX_SAFE_INTEGER) {
    return Number(lexeme);
  }
  return new JsonNumber(lexeme);
}

function plainNumberOf(lexeme: string): number | string {
  const value = Number(lexeme);
  const isExactInteger = !INTEGER_LEXEME.test(lexeme) || Number.isSafeInteger(value);
  return Number.isFinite(value) && isExactInteger ? value : lexeme;
}

export function withPlainNumbers(value: JsonValue): JsonValue {
  if (value instanceof JsonNumber) {
    return plainNumberOf(value.lexeme);
  }
  if (Array.isArray(value)) {
    return value.map(withPlainNumbers);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withPlainNumbers(entry)]));
  }
  return value;
}
