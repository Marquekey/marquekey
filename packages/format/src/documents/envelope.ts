import { z } from "zod";
import {
  ACTIVATION_REQUEST_TYP,
  ARTIFACT_MANIFEST_TYP,
  BRAND_TYP,
  DEACTIVATION_REQUEST_TYP,
  EMISSION_REPORT_TYP,
  ISSUER_REQUEST_TYP,
  ISSUER_TYP,
  LICENSE_TYP,
  REFRESH_REQUEST_TYP,
  REVOCATION_TYP,
  TRIAL_CLAIM_TYP,
  TRIAL_REQUEST_TYP,
} from "../grammar.ts";
import { JWS_ALG } from "../jws.ts";
import { idSchema } from "./types.ts";

export const DOCUMENT_TYPS = [
  ISSUER_TYP,
  ISSUER_REQUEST_TYP,
  LICENSE_TYP,
  REVOCATION_TYP,
  ACTIVATION_REQUEST_TYP,
  REFRESH_REQUEST_TYP,
  DEACTIVATION_REQUEST_TYP,
  TRIAL_REQUEST_TYP,
  TRIAL_CLAIM_TYP,
  BRAND_TYP,
  EMISSION_REPORT_TYP,
  ARTIFACT_MANIFEST_TYP,
] as const;
export type DocumentTyp = (typeof DOCUMENT_TYPS)[number];

export const jwsHeaderSchema = z.strictObject({
  alg: z.literal(JWS_ALG),
  typ: z.enum(DOCUMENT_TYPS),
  kid: idSchema,
});
export type JwsHeader = z.infer<typeof jwsHeaderSchema>;
