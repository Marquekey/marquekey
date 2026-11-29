import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["order.created", "order.paid", "order.expired", "order.mismatch"],
  internal: ["order.failed"],
});
