import { z } from "zod";
import { prefixedIdSchema, timestampSchema } from "../primitives.ts";
import { bundleSchema, positiveIntegerSchema } from "./common.ts";

export const leaseRequestSchema = z.object({ seconds: positiveIntegerSchema.optional() });
export type LeaseRequest = z.infer<typeof leaseRequestSchema>;

export const leaseResponseSchema = z.object({
  leaseId: prefixedIdSchema("lea_"),
  bundle: bundleSchema,
  expiresAt: timestampSchema,
  renewAfter: timestampSchema,
  serverTime: timestampSchema,
});
export type LeaseResponse = z.infer<typeof leaseResponseSchema>;

export const leaseReleaseResponseSchema = z.object({
  leaseId: prefixedIdSchema("lea_"),
  releasedAt: timestampSchema,
});
export type LeaseReleaseResponse = z.infer<typeof leaseReleaseResponseSchema>;
