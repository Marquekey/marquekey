import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "02",
  {
    webhook: [],
    internal: ["onboarding.completed", "onboarding.first_verify"],
  },
  {
    "onboarding.first_verify": z.looseObject({
      elapsedSeconds: z.number().int().min(0),
      source: z.enum(["cloud", "selfhosted"]),
    }),
  },
);
