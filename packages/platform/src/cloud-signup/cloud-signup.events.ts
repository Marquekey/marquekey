import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "05",
  { webhook: [], internal: ["vendor.signed_up", "user.credentials_cleared"] },
  {
    "vendor.signed_up": z.looseObject({
      userId: z.string(),
      plan: z.string(),
      productId: z.string(),
      licenseId: z.string(),
      via: z.enum(["email", "github", "google"]).optional(),
    }),
    "user.credentials_cleared": z.looseObject({ reason: z.literal("social_sign_in"), provider: z.string() }),
  },
);
