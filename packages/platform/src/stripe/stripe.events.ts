import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["stripe.connected", "stripe.disconnected", "stripe.connection_error"],
  internal: [],
});
