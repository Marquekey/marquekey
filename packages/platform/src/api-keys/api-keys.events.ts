import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["api_key.created", "api_key.revoked"],
});
