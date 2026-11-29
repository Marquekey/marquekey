import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "setup.linkTtlHours": defineSetting("01", "instance", intRange(1, 168), 24, {
    label: defineMessage("The setup link works for"),
    group: GROUP,
  }),
  "setup.perIpPerMinute": defineSetting("01", "instance", intRange(1, 100), 10, {
    label: defineMessage("Setup attempts per IP each minute"),
    group: GROUP,
  }),
} as const;
