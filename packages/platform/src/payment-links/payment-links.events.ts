import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["payment_link.created", "payment_link.paid", "payment_link.expired", "payment_link.canceled"],
  internal: ["payment_link.resent"],
});
