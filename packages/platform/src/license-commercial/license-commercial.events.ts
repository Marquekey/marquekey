import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["license.terms_clamped"],
  internal: [],
});
