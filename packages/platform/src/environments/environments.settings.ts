import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Environments");

export const SETTINGS = {
  "environments.maxPerProduct": defineSetting("07", "vendor", intRange(1, 10), 3, {
    label: defineMessage("Environments per product"),
    group: GROUP,
  }),
} as const;
