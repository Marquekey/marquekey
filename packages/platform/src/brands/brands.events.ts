import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: ["brand.updated", "domain.added", "domain.failed"],
});
