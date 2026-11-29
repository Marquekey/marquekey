import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("U", {
  webhook: [],
  internal: [
    "instance.update_available",
    "instance.update_requested",
    "instance.update_succeeded",
    "instance.update_failed",
    "instance.update_rolled_back_manually",
  ],
});
