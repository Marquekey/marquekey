import { z } from "zod";
import { EMAIL_MAX_BYTES, HOSTNAME_MAX_BYTES, VERSION_MAX_BYTES } from "../grammar.ts";
import { isSourceUrl } from "../src-url.ts";
import {
  documentModeSchema,
  idSchema,
  jwkSchema,
  labelsSchema,
  nonceSchema,
  numericDateSchema,
  printableSchema,
  safeIntegerSchema,
  thumbprintSchema,
  usageSchema,
  utf8StringSchema,
} from "./types.ts";

export const instanceVersionSchema = printableSchema(VERSION_MAX_BYTES);

export const activationRequestSchema = z
  .object({
    jwk: jwkSchema,
    aud: idSchema,
    mod: documentModeSchema,
    lkh: thumbprintSchema.optional(),
    alc: thumbprintSchema.optional(),
    epoch: safeIntegerSchema,
    nonce: nonceSchema,
    iat: numericDateSchema,
    takeover: z.boolean().optional(),
    hostname: utf8StringSchema(HOSTNAME_MAX_BYTES).optional(),
    version: instanceVersionSchema.optional(),
    labels: labelsSchema.optional(),
    usage: usageSchema.optional(),
  })
  .refine((request) => (request.lkh === undefined) !== (request.alc === undefined), {
    message: "Exactly one of lkh and alc is required",
  });
export type ActivationRequest = z.infer<typeof activationRequestSchema>;

export const refreshRequestSchema = z.object({
  jwk: jwkSchema,
  aud: idSchema,
  sub: idSchema,
  epoch: safeIntegerSchema,
  nonce: nonceSchema,
  iat: numericDateSchema,
  takeover: z.boolean().optional(),
  version: instanceVersionSchema.optional(),
  labels: labelsSchema.optional(),
  usage: usageSchema.optional(),
});
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const deactivationRequestSchema = z.object({
  jwk: jwkSchema,
  aud: idSchema,
  sub: idSchema,
  epoch: safeIntegerSchema,
  nonce: nonceSchema,
  iat: numericDateSchema,
});
export type DeactivationRequest = z.infer<typeof deactivationRequestSchema>;

export const trialRequestSchema = z.object({
  jwk: jwkSchema,
  aud: idSchema,
  epoch: safeIntegerSchema,
  nonce: nonceSchema,
  iat: numericDateSchema,
  returnUrl: z.string().refine(isSourceUrl, { message: "Invalid returnUrl" }),
  email: z.email().max(EMAIL_MAX_BYTES).optional(),
  version: instanceVersionSchema.optional(),
});
export type TrialRequest = z.infer<typeof trialRequestSchema>;

export const trialClaimSchema = z.object({
  jwk: jwkSchema,
  aud: idSchema,
  nonce: nonceSchema,
  iat: numericDateSchema,
});
export type TrialClaim = z.infer<typeof trialClaimSchema>;
