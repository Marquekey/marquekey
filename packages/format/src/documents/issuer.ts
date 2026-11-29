import { z } from "zod";
import {
  ANY_FEATURE,
  CAPABILITIES_MAX,
  FEATURE,
  ISSUER_CAPABILITIES,
  ISSUER_ID,
  ISSUER_NAME_MAX_BYTES,
} from "../grammar.ts";
import { FORMAT_LIMITS } from "../limits.ts";
import {
  documentModeSchema,
  durationSchema,
  featureSchema,
  hasUniqueEntries,
  idSchema,
  jwkSchema,
  limitsSchema,
  numericDateSchema,
  safeIntegerSchema,
  thumbprintSchema,
  utf8StringSchema,
} from "./types.ts";

export const issuerCapabilitySchema = z.enum(ISSUER_CAPABILITIES);

export const issuerIdSchema = z.string().regex(ISSUER_ID);

export const issuerNameSchema = utf8StringSchema(ISSUER_NAME_MAX_BYTES);

export const certificateCapabilitiesSchema = z
  .array(featureSchema)
  .max(CAPABILITIES_MAX)
  .refine(hasUniqueEntries, { message: "Capabilities must be unique" });

export const requestedCapabilitiesSchema = z
  .array(issuerCapabilitySchema)
  .refine(hasUniqueEntries, { message: "Capabilities must be unique" });

export const ceilingFeaturesSchema = z
  .array(
    z
      .string()
      .max(FORMAT_LIMITS.keyBytes)
      .refine((feature) => feature === ANY_FEATURE || FEATURE.test(feature)),
  )
  .max(FORMAT_LIMITS.features)
  .refine(hasUniqueEntries, { message: "Features must be unique" })
  .refine((features) => !features.includes(ANY_FEATURE) || features.length === 1, {
    message: `"${ANY_FEATURE}" must be the only feature`,
  });

export const issuerClaimsSchema = z.object({
  iss: thumbprintSchema,
  sub: issuerIdSchema,
  aud: idSchema,
  mod: documentModeSchema,
  cnf: z.object({ jwk: jwkSchema }),
  cap: certificateCapabilitiesSchema,
  features: ceilingFeaturesSchema,
  limits: limitsSchema,
  mdl: durationSchema,
  mac: safeIntegerSchema,
  nbf: numericDateSchema,
  iat: numericDateSchema,
  exp: numericDateSchema,
  grace: durationSchema,
  name: issuerNameSchema.optional(),
});
export type IssuerClaims = z.infer<typeof issuerClaimsSchema>;
