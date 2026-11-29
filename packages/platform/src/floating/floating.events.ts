import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: ["lease.expired", "lease.denied"],
  internal: ["lease.granted", "lease.released"],
});
