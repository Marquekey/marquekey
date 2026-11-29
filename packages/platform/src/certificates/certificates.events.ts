import { z } from "zod";
import { defineEvents } from "../entries.ts";

const certificate = { certificateId: z.string(), host: z.string(), kind: z.enum(["store", "portal", "src"]) };

export const EVENTS = defineEvents(
  "05",
  { webhook: [], internal: ["domain.certificate_issued", "domain.certificate_failed"] },
  {
    "domain.certificate_issued": z.strictObject({ ...certificate, notAfter: z.string(), isRenewal: z.boolean() }),
    "domain.certificate_failed": z.strictObject({ ...certificate, attempts: z.number().int(), error: z.string() }),
  },
);
