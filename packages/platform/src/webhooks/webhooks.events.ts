import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: [
    "webhook.created",
    "webhook.updated",
    "webhook.deleted",
    "webhook.secret_rotated",
    "webhook.delivery_retried",
  ],
});
