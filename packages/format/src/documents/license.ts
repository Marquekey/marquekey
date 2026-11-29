import { z } from "zod";
import { CUSTOMER_NAME_MAX_BYTES, type Term, termOf } from "../grammar.ts";
import {
  documentModeSchema,
  durationSchema,
  featuresSchema,
  idSchema,
  limitsSchema,
  metaSchema,
  numericDateSchema,
  positiveIntegerSchema,
  thumbprintSchema,
  utf8StringSchema,
} from "./types.ts";

export const termSchema = z
  .object({ kind: z.string(), interval: z.string().optional() })
  .transform((term): Term => termOf(term.kind, term.interval));

export const licenseClaimsSchema = z.object({
  iss: idSchema,
  aud: idSchema,
  sub: idSchema,
  jti: idSchema,
  mod: documentModeSchema,
  cnf: z.object({ jkt: thumbprintSchema }),
  iat: numericDateSchema,
  nbf: numericDateSchema,
  exp: numericDateSchema,
  grace: durationSchema,
  cte: numericDateSchema.optional(),
  plan: idSchema,
  cus: idSchema,
  cus_name: utf8StringSchema(CUSTOMER_NAME_MAX_BYTES).optional(),
  features: featuresSchema,
  limits: limitsSchema,
  term: termSchema.optional().transform((term): Term => term ?? { kind: "fixed" }),
  src: z.string(),
  meta: metaSchema.optional(),
  msv: positiveIntegerSchema.optional(),
  req: thumbprintSchema.optional(),
});
export type LicenseClaims = z.infer<typeof licenseClaimsSchema>;
