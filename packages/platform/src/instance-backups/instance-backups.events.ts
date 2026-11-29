import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: [
    "instance_backup.requested",
    "instance_backup.completed",
    "instance_backup.failed",
    "instance_backup.destinations_updated",
    "instance_recovery_key.created",
    "instance_recovery_key.retired",
    "instance.trust_reviewed",
  ],
});
