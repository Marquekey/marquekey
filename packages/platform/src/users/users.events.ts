import { z } from "zod";
import { defineEvents } from "../entries.ts";

const step = z.enum(["sign_in", "reauthentication", "second_factor"]);

export const EVENTS = defineEvents(
  "01",
  {
    webhook: [],
    internal: [
      "user.password_changed",
      "user.social_account_linked",
      "user.social_account_unlinked",
      "user.profile_updated",
      "user.signed_in",
      "user.sign_in_failed",
      "user.locked_out",
    ],
  },
  {
    "user.signed_in": z.strictObject({
      method: z.enum(["password", "passkey", "github", "google", "sso"]),
      sessionId: z.string(),
    }),
    "user.sign_in_failed": z.strictObject({ step }),
    "user.locked_out": z.strictObject({ step, lockedUntil: z.string() }),
  },
);
