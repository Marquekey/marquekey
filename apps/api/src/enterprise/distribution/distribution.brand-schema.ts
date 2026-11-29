import { defineMessage } from "@marquekey/i18n";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { z } from "zod";
import {
  ALLOWED_TYPES,
  type AssetType,
  CONTENT_TYPES,
  checkBrandAsset,
  rasterSizeOf,
} from "../../brand/brand.assets.ts";
import { AppError } from "../../infra/errors.ts";
import type { AssetSlot, AssetSlots } from "./distribution.schemas.ts";

export interface AssetLimits {
  imageBytes: number;
  fontBytes: number;
}

export interface CheckedAsset {
  contentType: string;
  extension: AssetType;
}

const PATTERN_MAX_LENGTH = 256;
const PROBLEMS_MAX = 20;
const REPEATS = new Set(["+", "*", "{"]);
const QUANTIFIERS = new Set(["+", "*", "?", "{"]);

const FORMATS: Record<string, (value: string) => boolean> = {
  uri: (value) => z.url().safeParse(value).success,
  email: (value) => z.email().safeParse(value).success,
  uuid: (value) => z.uuid().safeParse(value).success,
  hostname: (value) => z.hostname().safeParse(value).success,
  date: (value) => z.iso.date().safeParse(value).success,
  "date-time": (value) => z.iso.datetime({ offset: true }).safeParse(value).success,
};

function compilerOf() {
  const compiler = new Ajv2020({
    allErrors: true,
    logger: false,
    strict: true,
    strictRequired: false,
    strictTypes: false,
    strictTuples: false,
    validateFormats: true,
  });
  for (const [name, validate] of Object.entries(FORMATS)) {
    compiler.addFormat(name, validate);
  }
  return compiler;
}

function skipEscape(pattern: string, at: number): { next: number; isBackreference: boolean } {
  return { next: at + 1, isBackreference: /[1-9k]/.test(pattern[at + 1] ?? "") };
}

function skipClass(pattern: string, at: number): number {
  let next = at + 1;
  while (next < pattern.length && pattern[next] !== "]") {
    next += pattern[next] === "\\" ? 2 : 1;
  }
  return next;
}

function hasRiskyRepeat(pattern: string): boolean {
  const groups: boolean[] = [false];
  for (let at = 0; at < pattern.length; at += 1) {
    const character = pattern[at] ?? "";
    if (character === "\\") {
      const { next, isBackreference } = skipEscape(pattern, at);
      if (isBackreference) {
        return true;
      }
      at = next;
    } else if (character === "[") {
      at = skipClass(pattern, at);
    } else if (character === "(") {
      groups.push(false);
    } else if (character === "|" || QUANTIFIERS.has(character)) {
      groups[groups.length - 1] = true;
    } else if (character === ")") {
      const isInnerRisky = groups.pop() ?? false;
      if (isInnerRisky && REPEATS.has(pattern[at + 1] ?? "")) {
        return true;
      }
      groups[groups.length - 1] = isInnerRisky || (groups.at(-1) ?? false);
    }
  }
  return false;
}

function patternsOf(value: unknown, path: string): { path: string; pattern: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => patternsOf(item, `${path}/${index}`));
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, item]) => {
    const here = `${path}/${key}`;
    const own = key === "pattern" && typeof item === "string" ? [{ path: here, pattern: item }] : [];
    const named =
      key === "patternProperties" && typeof item === "object" && item !== null
        ? Object.keys(item).map((pattern) => ({ path: here, pattern }))
        : [];
    return [...own, ...named, ...patternsOf(item, here)];
  });
}

function invalidSchema(path: string, reason: string) {
  return new AppError(
    "distribution_schema_invalid",
    defineMessage("the brand schema is not valid at {path}: {reason}"),
    { path, reason },
    { path },
  );
}

function compileBrandSchema(schema: Record<string, unknown>): ValidateFunction {
  try {
    return compilerOf().compile(schema);
  } catch (error) {
    throw invalidSchema("/", error instanceof Error ? error.message : "it does not compile");
  }
}

export function assertBrandSchema(schema: Record<string, unknown>) {
  if (schema.type !== "object") {
    throw invalidSchema("/type", "a brand is a JSON object");
  }
  const risky = patternsOf(schema, "").find(
    ({ pattern }) => pattern.length > PATTERN_MAX_LENGTH || hasRiskyRepeat(pattern),
  );
  if (risky) {
    throw invalidSchema(risky.path, "the pattern is too long or repeats a group that can match in several ways");
  }
  compileBrandSchema(schema);
}

export function assertAssetSlots(slots: AssetSlots) {
  for (const [slot, definition] of Object.entries(slots)) {
    const allowed: readonly AssetType[] = ALLOWED_TYPES[kindOf(slot as AssetSlot)];
    const foreign = definition.types.find((type) => !allowed.includes(type));
    if (foreign) {
      throw invalidSchema(`/assetSlots/${slot}/types`, `${foreign} is not a type of this slot`);
    }
  }
}

function problemOf(error: ErrorObject) {
  const { additionalProperty, missingProperty } = error.params as Record<string, string | undefined>;
  const leaf = additionalProperty ?? missingProperty;
  return {
    path: leaf === undefined ? error.instancePath || "/" : `${error.instancePath}/${leaf}`,
    keyword: error.keyword,
  };
}

export function assertBrandMatches(schema: Record<string, unknown>, brand: Record<string, unknown>) {
  const validate = compileBrandSchema(schema);
  if (validate(brand)) {
    return;
  }
  const problems = (validate.errors ?? []).slice(0, PROBLEMS_MAX).map(problemOf);
  const path = problems[0]?.path ?? "/";
  throw new AppError(
    "brand_schema_invalid",
    defineMessage("{path} does not match the brand schema"),
    { path },
    {
      path,
      problems,
    },
  );
}

const ASSET_MESSAGES = {
  unknown: defineMessage("the schema has no slot {slot}"),
  required: defineMessage("the slot {slot} needs an asset"),
  encoding: defineMessage("the asset of slot {slot} is not base64"),
  problem: defineMessage("the asset of slot {slot} is not valid: {reason}"),
};

export function invalidAsset(kind: keyof typeof ASSET_MESSAGES, slot: string, reason = "") {
  return new AppError("brand_asset_invalid", ASSET_MESSAGES[kind], { slot, reason }, { slot });
}

function kindOf(slot: AssetSlot) {
  return slot === "font" ? "font_woff2" : slot;
}

function typeOf(contentType: string): AssetType {
  const entry = Object.entries(CONTENT_TYPES).find(([, value]) => value === contentType);
  return (entry?.[0] ?? "png") as AssetType;
}

function ceilingOf(slot: AssetSlot, limits: AssetLimits, maxBytes: number | null) {
  const setting = slot === "font" ? limits.fontBytes : limits.imageBytes;
  return Math.min(setting, maxBytes ?? setting);
}

export function checkSlotAsset(
  slots: AssetSlots,
  slot: AssetSlot,
  bytes: Uint8Array,
  limits: AssetLimits,
): CheckedAsset {
  const definition = slots[slot];
  if (!definition) {
    throw invalidAsset("unknown", slot);
  }
  const ceilingKb = ceilingOf(slot, limits, definition.maxBytes) / 1024;
  const checked = checkBrandAsset(kindOf(slot), bytes, { logoKb: ceilingKb, faviconKb: ceilingKb, fontKb: ceilingKb });
  if (!checked.ok) {
    throw invalidAsset("problem", slot, checked.problem);
  }
  const type = typeOf(checked.contentType);
  if (!definition.types.includes(type)) {
    throw invalidAsset("problem", slot, "type_not_allowed");
  }
  const size = type === "png" || type === "ico" ? rasterSizeOf(type, bytes) : null;
  const isTooWide = definition.maxWidth !== null && (size?.width ?? 0) > definition.maxWidth;
  const isTooTall = definition.maxHeight !== null && (size?.height ?? 0) > definition.maxHeight;
  if (isTooWide || isTooTall) {
    throw invalidAsset("problem", slot, "bad_dimensions");
  }
  return { contentType: checked.contentType, extension: type };
}

export function assertRequiredSlots(slots: AssetSlots, assets: Record<string, string>) {
  const missing = Object.entries(slots).find(([slot, definition]) => definition.required && !assets[slot]);
  if (missing) {
    throw invalidAsset("required", missing[0]);
  }
  const unknown = Object.keys(assets).find((slot) => !Object.hasOwn(slots, slot));
  if (unknown) {
    throw invalidAsset("unknown", unknown);
  }
}
