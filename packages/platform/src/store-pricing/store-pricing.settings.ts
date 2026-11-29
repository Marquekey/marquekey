import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Store");

export const SETTINGS = {
  "store.maxAddonsPerProduct": defineSetting("03", "vendor", intRange(1, 500), 50, {
    label: defineMessage("Most add-ons in one product and mode"),
    group: GROUP,
  }),
  "store.maxStorePlansPerProduct": defineSetting("03", "vendor", intRange(1, 500), 50, {
    label: defineMessage("Most store plans in one product and mode"),
    group: GROUP,
  }),
  "store.maxSupportLevelsPerProduct": defineSetting("03", "vendor", intRange(1, 100), 20, {
    label: defineMessage("Most support levels in one product and mode"),
    group: GROUP,
  }),
} as const;
