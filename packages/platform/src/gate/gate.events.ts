import { z } from "zod";
import { CAPABILITY_LIMIT_KEYS, defineEvents } from "../entries.ts";

export const EVENTS = {
  ...defineEvents(
    "01",
    {
      webhook: [],
      internal: ["capability.limit_reached", "instance_license.activated", "instance_license.deactivated"],
    },
    {
      "capability.limit_reached": z.looseObject({
        limitKey: z.enum(CAPABILITY_LIMIT_KEYS),
        limit: z.number().int().nonnegative(),
        used: z.number().int().nonnegative(),
      }),
      "instance_license.activated": z.looseObject({
        via: z.enum(["online", "offline"]),
        licenseId: z.string(),
      }),
    },
  ),
  ...defineEvents("07", { webhook: [], internal: ["capability.locked", "capability.unlocked"] }),
};
