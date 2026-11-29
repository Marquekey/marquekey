import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "02",
  {
    webhook: [],
    internal: ["cli.login_approved", "cli.login_denied", "cli.session_revoked", "cli.session_reauthenticated"],
  },
  {
    "cli.login_approved": z.strictObject({
      loginId: z.string(),
      clientName: z.string(),
      hostname: z.string(),
      modeMax: liveOrTestSchema,
    }),
    "cli.login_denied": z.strictObject({
      loginId: z.string(),
      kind: z.enum(["login", "reauth"]),
      clientName: z.string(),
      hostname: z.string(),
    }),
    "cli.session_reauthenticated": z.strictObject({
      sessionId: z.string(),
      method: z.enum(["password", "passkey"]),
    }),
    "cli.session_revoked": z.strictObject({
      sessionId: z.string(),
      userAgent: z.string(),
      modeMax: liveOrTestSchema,
      reason: z.enum(["logout", "dashboard"]),
    }),
  },
);
