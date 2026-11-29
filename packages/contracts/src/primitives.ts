import { z } from "zod";

const ENVIRONMENT_NAME_MAX_LENGTH = 20;
export const KEY_MAX_BYTES = 128;
const LABEL_VALUE_MAX_BYTES = 64;
const CURSOR_MAX_LENGTH = 512;
const MAX_LABELS = 8;
const MAX_USAGE_COUNTERS = 32;

const ULID_BODY = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const KEY_GRAMMAR = /^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$/;
export const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;

const idPrefixSchema = z.templateLiteral([z.string().regex(/^[a-z]{2,5}$/), "_"]);
const ulidSchema = z.string().regex(ULID_BODY);
export const nonNegativeSafeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const base64url32BytesSchema = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);

export const marquekeyIdSchema = z.templateLiteral([idPrefixSchema, ulidSchema]);

export function prefixedIdSchema<P extends string>(prefix: P) {
  if (!idPrefixSchema.safeParse(prefix).success) {
    throw new Error(`Invalid id prefix "${prefix}"`);
  }
  return z.templateLiteral([prefix, ulidSchema]);
}

export const LIVE_OR_TEST_MODES = ["test", "live"] as const;
export const liveOrTestSchema = z.enum(LIVE_OR_TEST_MODES);
export type LiveOrTest = z.infer<typeof liveOrTestSchema>;

export const modeSchema = z.union([
  liveOrTestSchema,
  z.templateLiteral(["e_", z.string().regex(new RegExp(`^[a-z0-9-]{1,${ENVIRONMENT_NAME_MAX_LENGTH}}$`))]),
]);
export type Mode = z.infer<typeof modeSchema>;

export const DOCUMENT_MODES = ["test", "live", "dev"] as const;
export const documentModeSchema = z.enum(DOCUMENT_MODES);
export type DocumentMode = z.infer<typeof documentModeSchema>;

export const CREDENTIAL_KINDS = ["cookie", "cli", "api_key", "instance"] as const;
export const credentialKindSchema = z.enum(CREDENTIAL_KINDS);
export type CredentialKind = z.infer<typeof credentialKindSchema>;

export const LOCALES = ["en", "es", "pt-BR", "de", "hi", "ar"] as const;
export const localeSchema = z.enum(LOCALES);
export type Locale = z.infer<typeof localeSchema>;

export const featureKeySchema = z.string().min(1).max(KEY_MAX_BYTES).regex(KEY_GRAMMAR);
export const limitKeySchema = featureKeySchema;

export const limitValueSchema = nonNegativeSafeIntegerSchema;
export const numericDateSchema = nonNegativeSafeIntegerSchema;
export const durationSchema = nonNegativeSafeIntegerSchema;

export const timestampSchema = z.iso.datetime({ offset: true });

export const jktSchema = base64url32BytesSchema;

export const COMPOSITE_ALGORITHM = "mldsa65-ed25519";
const COMPOSITE_PUBLIC_KEY_LENGTH = 2646;
export const COMPOSITE_PUBLIC_KEY_PATTERN = `[A-Za-z0-9_-]{${COMPOSITE_PUBLIC_KEY_LENGTH - 1}}[AQgw]`;
const base64urlCompositePublicKeySchema = z.string().regex(new RegExp(`^${COMPOSITE_PUBLIC_KEY_PATTERN}$`));

export const jwkCompositeSchema = z.object({
  kty: z.literal("AKP"),
  alg: z.literal(COMPOSITE_ALGORITHM),
  pub: base64urlCompositePublicKeySchema,
  priv: z.never().optional(),
  d: z.never().optional(),
  seed: z.never().optional(),
});

export const labelsSchema = z
  .record(limitKeySchema, z.string().max(LABEL_VALUE_MAX_BYTES).regex(PRINTABLE_ASCII))
  .refine((labels) => Object.keys(labels).length <= MAX_LABELS, { message: `At most ${MAX_LABELS} labels` });

export const usageCountersSchema = z
  .record(limitKeySchema, nonNegativeSafeIntegerSchema)
  .refine((usage) => Object.keys(usage).length <= MAX_USAGE_COUNTERS, {
    message: `At most ${MAX_USAGE_COUNTERS} usage counters`,
  });

export const currencySchema = z.string().regex(/^[a-z]{3}$/);
export const amountSchema = nonNegativeSafeIntegerSchema;

export const cursorSchema = z
  .string()
  .min(1)
  .max(CURSOR_MAX_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/);

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({ data: z.array(item), nextCursor: cursorSchema.nullable() });
}
