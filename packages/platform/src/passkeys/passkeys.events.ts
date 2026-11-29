import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["user.passkey_added", "user.passkey_removed"],
});
