import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: [],
  internal: [
    "siem.destination_created",
    "siem.destination_updated",
    "siem.destination_deleted",
    "siem.destination_paused",
    "siem.destination_resumed",
    "siem.destination_replayed",
    "siem.destination_failing",
    "siem.destination_recovered",
  ],
});
