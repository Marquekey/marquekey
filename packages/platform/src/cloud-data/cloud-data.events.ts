import { z } from "zod";
import { defineEvents } from "../entries.ts";

const scope = z.enum(["test", "live", "both"]);

export const EVENTS = defineEvents(
  "05",
  {
    webhook: ["data.import_applied"],
    internal: [
      "data.export_requested",
      "data.export_ready",
      "data.export_failed",
      "data.import_validated",
      "data.export_deleted",
      "data.import_canceled",
      "vendor.move_started",
      "vendor.move_canceled",
      "vendor.moved",
    ],
  },
  {
    "data.export_requested": z.strictObject({ exportId: z.string(), scope, isFinal: z.boolean() }),
    "data.export_ready": z.strictObject({ exportId: z.string(), sha256: z.string(), rows: z.number().int() }),
    "data.export_failed": z.strictObject({ exportId: z.string(), reason: z.string().max(200) }),
    "data.import_validated": z.strictObject({
      importId: z.string(),
      source: z.enum(["csv", "keygen", "marquekey"]),
      status: z.enum(["ready", "failed"]),
      rows: z.number().int(),
    }),
    "data.export_deleted": z.strictObject({ exportId: z.string(), status: z.string() }),
    "data.import_canceled": z.strictObject({ importId: z.string(), source: z.enum(["csv", "keygen", "marquekey"]) }),
    "data.import_applied": z.looseObject({
      importId: z.string(),
      source: z.enum(["csv", "keygen", "marquekey"]),
      rows: z.number().int(),
    }),
    "vendor.move_started": z.strictObject({ url: z.string(), exportId: z.string() }),
    "vendor.move_canceled": z.strictObject({ status: z.string() }),
    "vendor.moved": z.strictObject({ url: z.string(), disconnectedConnections: z.number().int() }),
  },
);
