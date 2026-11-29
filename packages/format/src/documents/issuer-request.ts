import { z } from "zod";
import { ceilingFeaturesSchema, issuerIdSchema, issuerNameSchema, requestedCapabilitiesSchema } from "./issuer.ts";
import {
  documentModeSchema,
  durationSchema,
  idSchema,
  jwkSchema,
  limitsSchema,
  nonceSchema,
  numericDateSchema,
  safeIntegerSchema,
} from "./types.ts";

export const issuerRequestSchema = z.object({
  jwk: jwkSchema,
  aud: idSchema,
  mod: documentModeSchema,
  sub: issuerIdSchema.optional(),
  iat: numericDateSchema,
  nonce: nonceSchema,
  name: issuerNameSchema.optional(),
  want: z.object({
    cap: requestedCapabilitiesSchema,
    features: ceilingFeaturesSchema,
    limits: limitsSchema,
    mdl: durationSchema,
    mac: safeIntegerSchema,
  }),
});
export type IssuerRequest = z.infer<typeof issuerRequestSchema>;
