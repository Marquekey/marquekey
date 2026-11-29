import { z } from "zod";
import { COMPOSITE_ALGORITHM } from "../composite.ts";
import {
  BASE64URL_16_BYTES,
  BASE64URL_32_BYTES,
  BASE64URL_COMPOSITE_PUBLIC_KEY,
  DOCUMENT_MODES,
  FEATURE,
  ID,
  isJsonObject,
  isRelativePath,
  LABEL_VALUE_MAX_BYTES,
  metaDepthOf,
  PRINTABLE_ASCII,
  RELATIVE_PATH,
  SHA256_HEX,
} from "../grammar.ts";
import { type JsonObject, rawBytesOf, utf8Length } from "../json.ts";
import { FORMAT_LIMITS } from "../limits.ts";

export const documentModeSchema = z.enum(DOCUMENT_MODES);
export type DocumentMode = z.infer<typeof documentModeSchema>;

export function utf8StringSchema(maxBytes: number) {
  return z.string().superRefine((value, ctx) => {
    if (utf8Length(value) > maxBytes) {
      ctx.addIssue({ code: "too_big", origin: "string", maximum: maxBytes, inclusive: true, input: value });
    }
  });
}

export function printableSchema(maxBytes: number) {
  return z.string().max(maxBytes).regex(PRINTABLE_ASCII);
}

function keyCountSchema<T extends z.ZodType>(record: T, maximum: number) {
  return record.superRefine((value, ctx) => {
    if (Object.keys(value as object).length > maximum) {
      ctx.addIssue({ code: "too_big", origin: "object", maximum, inclusive: true, input: value });
    }
  });
}

export function hasUniqueEntries(values: string[]): boolean {
  return new Set(values).size === values.length;
}

export const idSchema = z.string().min(1).max(FORMAT_LIMITS.keyBytes).regex(ID);
export const featureSchema = z.string().max(FORMAT_LIMITS.keyBytes).regex(FEATURE);
export const limitKeySchema = featureSchema;

export const safeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const positiveIntegerSchema = safeIntegerSchema.min(1);
export const limitValueSchema = safeIntegerSchema;
export const numericDateSchema = safeIntegerSchema;
export const durationSchema = safeIntegerSchema;

export const thumbprintSchema = z.string().regex(BASE64URL_32_BYTES);
export const nonceSchema = z.string().regex(BASE64URL_16_BYTES);
export const sha256HexSchema = z.string().regex(SHA256_HEX);

export const relativePathSchema = z
  .string()
  .regex(RELATIVE_PATH)
  .refine(isRelativePath, { message: "Path segments cannot be . or .." });

export const jwkSchema = z.object({
  kty: z.literal("AKP"),
  alg: z.literal(COMPOSITE_ALGORITHM),
  pub: z.string().regex(BASE64URL_COMPOSITE_PUBLIC_KEY),
  priv: z.never().optional(),
  d: z.never().optional(),
  seed: z.never().optional(),
});
export type Jwk = z.infer<typeof jwkSchema>;

export const featuresSchema = z
  .array(featureSchema)
  .max(FORMAT_LIMITS.features)
  .refine(hasUniqueEntries, { message: "Features must be unique" });

export const limitsSchema = keyCountSchema(z.record(limitKeySchema, limitValueSchema), FORMAT_LIMITS.limits);

export const labelsSchema = keyCountSchema(
  z.record(limitKeySchema, printableSchema(LABEL_VALUE_MAX_BYTES)),
  FORMAT_LIMITS.labels,
);

export const usageSchema = keyCountSchema(z.record(limitKeySchema, safeIntegerSchema), FORMAT_LIMITS.usage);

export const metaSchema = z.custom<JsonObject>(isJsonObject).superRefine((value, ctx) => {
  if (rawBytesOf(value) > FORMAT_LIMITS.metaBytes) {
    ctx.addIssue({ code: "too_big", origin: "bytes", maximum: FORMAT_LIMITS.metaBytes, inclusive: true, input: value });
  }
  if (metaDepthOf(value) > FORMAT_LIMITS.metaDepth) {
    ctx.addIssue({ code: "too_big", origin: "depth", maximum: FORMAT_LIMITS.metaDepth, inclusive: true, input: value });
  }
});

export const jsonObjectSchema = z.custom<JsonObject>(isJsonObject);
