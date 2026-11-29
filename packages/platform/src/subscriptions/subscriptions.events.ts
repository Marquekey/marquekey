import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [
    "license.renewed",
    "subscription.created",
    "subscription.updated",
    "subscription.canceled",
    "subscription.past_due",
    "subscription.sync_failed",
    "payment.failed",
    "payment.refunded",
    "payment.disputed",
    "payment.dispute_closed",
  ],
  internal: ["subscription.cancel_requested", "subscription.cancel_failed"],
});
