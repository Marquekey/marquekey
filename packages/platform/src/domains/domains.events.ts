import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["domain.created", "domain.verified", "domain.deleted"],
});
