import { CREDENTIAL_KINDS } from "@marquekey/contracts/primitives";
import { z } from "zod";

export const STATUS_CLASSES = ["2xx", "3xx", "4xx", "5xx"] as const;

export const requestLogSummarySchema = z.object({
  id: z.string(),
  at: z.string(),
  method: z.string(),
  route: z.string(),
  path: z.string(),
  status: z.number().int(),
  code: z.string().nullable(),
  durationMs: z.number().int(),
  credentialKind: z.enum(CREDENTIAL_KINDS),
  credentialId: z.string().nullable(),
  instanceJkt: z.string().nullable(),
  productId: z.string().nullable(),
  requestId: z.string(),
});

export const requestLogDetailSchema = requestLogSummarySchema.extend({
  requestHeaders: z.record(z.string(), z.string()),
  requestBody: z.unknown(),
  responseBody: z.unknown(),
});

export type RequestLogSummary = z.infer<typeof requestLogSummarySchema>;
export type RequestLogDetail = z.infer<typeof requestLogDetailSchema>;
