import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "platformTokens.maxDays": defineSetting("01", "instance", intRange(1, 365), 90, {
    label: defineMessage("Longest life of an operator token"),
    group: GROUP,
  }),
} as const;
