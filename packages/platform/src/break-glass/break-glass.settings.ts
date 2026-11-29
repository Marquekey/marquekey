import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "breakGlass.maxMinutes": defineSetting("01", "instance", intRange(5, 1_440), 60, {
    label: defineMessage("Longest break-glass grant"),
    group: GROUP,
  }),
  "breakGlass.reasonMinLength": defineSetting("01", "instance", intRange(1, 200), 10, {
    label: defineMessage("Shortest reason of a break-glass grant"),
    group: GROUP,
  }),
} as const;
