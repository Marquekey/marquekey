import { z } from "zod";
import { modeSchema, prefixedIdSchema, timestampSchema } from "./primitives.ts";

const WEBHOOK_API_VERSION = "2026-10-21";
export const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export const webhookEnvelopeSchema = z.object({
  id: prefixedIdSchema("evt_"),
  type: z.string().regex(EVENT_TYPE_PATTERN),
  createdAt: timestampSchema,
  mode: modeSchema,
  productId: prefixedIdSchema("prod_").optional(),
  data: z.record(z.string(), z.unknown()),
  apiVersion: z.literal(WEBHOOK_API_VERSION),
});
export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;
