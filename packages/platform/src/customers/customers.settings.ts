import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "customers.maxContacts": defineSetting("01", "instance", intRange(1, 500), 20, {
    label: defineMessage("Contacts per customer"),
    group: defineMessage("Plans and licenses"),
  }),
} as const;
