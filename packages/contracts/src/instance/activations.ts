import { z } from "zod";
import { refreshReasonSchema, serverStatusSchema } from "../enums.ts";
import {
  durationSchema,
  labelsSchema,
  liveOrTestSchema,
  nonNegativeSafeIntegerSchema,
  prefixedIdSchema,
  timestampSchema,
  usageCountersSchema,
} from "../primitives.ts";
import { bundleSchema, instanceVersionSchema, jwsSchema, nonceSchema } from "./common.ts";

const REASON_MAX_LENGTH = 64;

export const activateBodySchema = z.object({ request: jwsSchema });
export type ActivateBody = z.infer<typeof activateBodySchema>;

export const activateResponseSchema = z.object({
  activationId: prefixedIdSchema("act_"),
  bundle: bundleSchema,
  renewAfter: timestampSchema,
  serverTime: timestampSchema,
  relay: z.boolean().optional(),
});
export type ActivateResponse = z.infer<typeof activateResponseSchema>;

export const refreshBodySchema = z.object({
  version: instanceVersionSchema.optional(),
  usage: usageCountersSchema.optional(),
  labels: labelsSchema.optional(),
  request: jwsSchema.optional(),
});
export type RefreshBody = z.infer<typeof refreshBodySchema>;

export const refreshReasonOrOpaqueSchema = z.union([refreshReasonSchema, z.string().max(REASON_MAX_LENGTH)]);

export const refreshResponseSchema = z.object({
  serverStatus: serverStatusSchema,
  reason: refreshReasonOrOpaqueSchema.optional(),
  bundle: bundleSchema.optional(),
  changed: z.boolean(),
  renewAfter: timestampSchema,
  serverTime: timestampSchema,
  serverEpoch: nonNegativeSafeIntegerSchema.optional(),
  revocation: jwsSchema.optional(),
  relay: z.boolean().optional(),
});
export type RefreshResponse = z.infer<typeof refreshResponseSchema>;

export const heartbeatBodySchema = refreshBodySchema.extend({ usage: usageCountersSchema });
export type HeartbeatBody = z.infer<typeof heartbeatBodySchema>;

export const heartbeatResponseSchema = refreshResponseSchema.omit({ bundle: true });
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;

export const deactivateBodySchema = z.object({ request: jwsSchema.optional() });
export type DeactivateBody = z.infer<typeof deactivateBodySchema>;

export const deactivateResponseSchema = z.object({ deactivatedAt: timestampSchema });
export type DeactivateResponse = z.infer<typeof deactivateResponseSchema>;

export const challengeResponseSchema = z.object({
  nonce: nonceSchema,
  serverTime: timestampSchema,
  expiresIn: durationSchema,
});
export type ChallengeResponse = z.infer<typeof challengeResponseSchema>;

export const revocationsQuerySchema = z.object({
  aud: prefixedIdSchema("prod_"),
  mod: liveOrTestSchema,
});
export type RevocationsQuery = z.infer<typeof revocationsQuerySchema>;
