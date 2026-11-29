import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "salesContacts.maxPerIpPerHour": defineSetting("03", "instance", intRange(1, 60), 5, {
    label: defineMessage("Contact sales requests per address and hour"),
    group: defineMessage("Store"),
  }),
} as const;
