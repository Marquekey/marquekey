import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const ACTIVATION_DEACTIVATION_VIAS = ["instance", "offline", "lost", "takeover", "license_revoked"] as const;

export const EVENTS = defineEvents(
  "01",
  {
    webhook: [
      "activation.created",
      "activation.deactivated",
      "activation.offline_issued",
      "activation.offline_refreshed",
      "activation.takeover",
      "activation.epoch_conflict",
      "activation.slot_released",
    ],
    internal: [],
  },
  { "activation.deactivated": z.looseObject({ via: z.enum(ACTIVATION_DEACTIVATION_VIAS) }) },
);
