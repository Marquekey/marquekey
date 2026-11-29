import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: ["environment.created", "environment.archived"],
  internal: ["environment.updated"],
});
