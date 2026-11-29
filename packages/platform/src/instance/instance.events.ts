import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: [
    "settings.updated",
    "instance_settings.updated",
    "email_settings.updated",
    "instance.restored",
    "data_key.marked_lost",
  ],
});
