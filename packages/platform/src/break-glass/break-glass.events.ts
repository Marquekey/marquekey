import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["break_glass.opened", "break_glass.revoked"],
});
