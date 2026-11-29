import { z } from "zod";

export const RELAY_EXPORT_CANON_PREFIX = "MK-RELAY1";

export const RELAY_TRAILER_START = '{"relay":';

export const batchRequestLineSchema = z.strictObject({
  request: z.string().min(1),
  borrowSeconds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

export type BatchRequestLine = z.infer<typeof batchRequestLineSchema>;

export const relayTrailerSchema = z.strictObject({
  relay: z.string().min(1),
  exportedAt: z.iso.datetime(),
  lastImportAt: z.iso.datetime().optional(),
  signature: z.string().min(1),
});

export type RelayTrailer = z.infer<typeof relayTrailerSchema>;

export const batchResultLineSchema = z.strictObject({
  requestHash: z.string().regex(/^[0-9a-f]{64}$/),
  ok: z.boolean(),
  bundle: z.string().min(1).optional(),
  activationId: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
});

export type BatchResultLine = z.infer<typeof batchResultLineSchema>;

export function relayExportCanon(
  trailer: Pick<RelayTrailer, "relay" | "exportedAt" | "lastImportAt">,
  requestsSha256Hex: string,
): string {
  return [
    RELAY_EXPORT_CANON_PREFIX,
    trailer.relay,
    trailer.exportedAt,
    trailer.lastImportAt ?? "",
    requestsSha256Hex,
  ].join("\n");
}
