import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: ["plan.created", "plan.updated", "plan.archived", "plan.copied_to_live"],
  internal: [],
});
