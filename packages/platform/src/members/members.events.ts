import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["user.joined", "user.role_changed", "user.removed", "user.operator_changed"],
});
