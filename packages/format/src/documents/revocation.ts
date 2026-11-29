import { z } from "zod";
import { ISSUER_ID, REVOKED_KID_MAX_BYTES } from "../grammar.ts";
import { FORMAT_LIMITS } from "../limits.ts";
import { documentModeSchema, idSchema, numericDateSchema, safeIntegerSchema, thumbprintSchema } from "./types.ts";

export const revokedIssuerSchema = z.object({
  kid: z.string().max(REVOKED_KID_MAX_BYTES).regex(ISSUER_ID),
  at: numericDateSchema,
});

export const revocationClaimsSchema = z.object({
  iss: thumbprintSchema,
  aud: idSchema,
  mod: documentModeSchema,
  seq: safeIntegerSchema,
  iat: numericDateSchema,
  revoked: z.array(revokedIssuerSchema).max(FORMAT_LIMITS.revocationEntries),
});
export type RevocationClaims = z.infer<typeof revocationClaimsSchema>;
