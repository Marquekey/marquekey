import { z } from "zod";
import { documentModeSchema, idSchema, jsonObjectSchema, numericDateSchema } from "./types.ts";

const PERIOD = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;

export const emissionReportClaimsSchema = z.object({
  iss: idSchema,
  aud: idSchema,
  mod: documentModeSchema,
  sub: idSchema,
  iat: numericDateSchema,
  period: z.string().regex(PERIOD),
  data: jsonObjectSchema,
});
export type EmissionReportClaims = z.infer<typeof emissionReportClaimsSchema>;
