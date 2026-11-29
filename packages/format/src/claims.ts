import {
  ANY_FEATURE,
  BASE64URL_16_BYTES,
  BASE64URL_32_BYTES,
  DOCUMENT_MODES,
  type DocumentMode,
  FEATURE,
  ID,
  ISSUER_ID,
  isCounter,
  isJsonObject,
  PRINTABLE_ASCII,
} from "./grammar.ts";
import { type JsonObject, type JsonValue, utf8Length } from "./json.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { FormatError, type VerifierError } from "./verifier-errors.ts";

export const CLOCK_TOLERANCE_SECONDS = 300;
export const ONLINE_NBF_BACKDATE_SECONDS = 86_400;
export const OFFLINE_NBF_BACKDATE_SECONDS = 86_400;

export function fail(code: VerifierError = "malformed"): never {
  throw new FormatError(code);
}

export function readObject(value: JsonValue | undefined): JsonObject {
  return isJsonObject(value) ? value : fail();
}

export function readString(value: JsonValue | undefined, maxBytes: number): string {
  if (typeof value !== "string") {
    fail();
  }
  return utf8Length(value) <= maxBytes ? value : fail("too_large");
}

export function readPrintable(value: JsonValue | undefined, maxBytes: number): string {
  const text = readString(value, maxBytes);
  return PRINTABLE_ASCII.test(text) ? text : fail();
}

function readKey(value: JsonValue | undefined, grammar: RegExp): string {
  const key = readString(value, FORMAT_LIMITS.keyBytes);
  return grammar.test(key) ? key : fail();
}

export function readId(value: JsonValue | undefined): string {
  return readKey(value, ID);
}

export function readIssuerId(value: JsonValue | undefined): string {
  return readKey(value, ISSUER_ID);
}

export function readFeature(value: JsonValue | undefined): string {
  return readKey(value, FEATURE);
}

export function readInteger(value: JsonValue | undefined): number {
  return isCounter(value) ? value : fail();
}

export function readMode(value: JsonValue | undefined): DocumentMode {
  return DOCUMENT_MODES.find((mode) => mode === value) ?? fail();
}

export function readThumbprint(value: JsonValue | undefined): string {
  return typeof value === "string" && BASE64URL_32_BYTES.test(value) ? value : fail();
}

export function readNonce(value: JsonValue | undefined): string {
  return typeof value === "string" && BASE64URL_16_BYTES.test(value) ? value : fail();
}

export function readUniqueList<T>(
  value: JsonValue | undefined,
  maxEntries: number,
  readEntry: (entry: JsonValue) => T,
): T[] {
  if (!Array.isArray(value)) {
    fail();
  }
  if (value.length > maxEntries) {
    fail("too_large");
  }
  const entries = value.map(readEntry);
  return new Set(entries).size === entries.length ? entries : fail();
}

export function readCeilingFeatures(value: JsonValue | undefined): string[] {
  const features = readUniqueList(value, FORMAT_LIMITS.features, (entry) =>
    entry === ANY_FEATURE ? ANY_FEATURE : readFeature(entry),
  );
  return features.includes(ANY_FEATURE) && features.length !== 1 ? fail() : features;
}

export interface MapValueRule<T extends JsonValue> {
  isValue: (entry: JsonValue) => entry is T;
  maxBytes?: number;
}

export function readKeyedMap<T extends JsonValue>(
  value: JsonValue | undefined,
  maxKeys: number,
  rule: MapValueRule<T>,
): Record<string, T> {
  const entries = Object.entries(readObject(value));
  if (entries.length > maxKeys) {
    fail("too_large");
  }
  if (!entries.every(([key, entry]) => FEATURE.test(key) && rule.isValue(entry))) {
    fail();
  }
  const { maxBytes = Number.POSITIVE_INFINITY } = rule;
  const isWithinSize = ([key, entry]: [string, JsonValue]) =>
    utf8Length(key) <= FORMAT_LIMITS.keyBytes && (typeof entry !== "string" || utf8Length(entry) <= maxBytes);
  return entries.every(isWithinSize) ? (Object.fromEntries(entries) as Record<string, T>) : fail("too_large");
}

export const COUNTER_RULE: MapValueRule<number> = { isValue: isCounter };

export function readLimits(value: JsonValue | undefined): Record<string, number> {
  return readKeyedMap(value, FORMAT_LIMITS.limits, COUNTER_RULE);
}

export function readOptionalInto<T extends object, K extends keyof T & string>(
  target: T,
  payload: JsonObject,
  claim: K,
  read: (value: JsonValue | undefined) => NonNullable<T[K]>,
): void {
  if (Object.hasOwn(payload, claim)) {
    target[claim] = read(payload[claim]);
  }
}

export function readDates(payload: JsonObject): { iat: number; nbf: number; exp: number } {
  const iat = readInteger(payload.iat);
  const nbf = readInteger(payload.nbf);
  const exp = readInteger(payload.exp);
  return iat <= exp && nbf <= exp ? { iat, nbf, exp } : fail();
}

export function currentTime(now: number | undefined): number {
  const time = now ?? Math.floor(Date.now() / 1000);
  return isCounter(time) ? time : fail("invalid_config");
}

export function isFutureIat(iat: number, now: number): boolean {
  return iat > now + CLOCK_TOLERANCE_SECONDS;
}
