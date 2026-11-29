import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["platform_token.created", "platform_token.revoked"],
});
