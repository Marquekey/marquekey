import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["user.second_factor_enabled", "user.second_factor_disabled", "user.second_factor_reset"],
});
