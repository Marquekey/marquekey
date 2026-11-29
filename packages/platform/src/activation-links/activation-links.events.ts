import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["activation_link.created", "activation_link.redeemed"],
  internal: [],
});
