import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["store.settings_updated", "store.sale_mode_changed"],
  internal: [],
});
