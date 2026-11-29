import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "02",
  { webhook: [], internal: ["dev_listen.started", "dev_listen.ended", "dev_listen.secret_rotated"] },
  {
    "dev_listen.started": z.strictObject({
      sessionId: z.string(),
      events: z.array(z.string()),
      productIds: z.array(z.string()).nullable(),
    }),
    "dev_listen.ended": z.strictObject({
      sessionId: z.string(),
      reason: z.enum(["closed", "idle", "replaced", "credential_gone"]),
    }),
    "dev_listen.secret_rotated": z.strictObject({ credentialKind: z.string() }),
  },
);
