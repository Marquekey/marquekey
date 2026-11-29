import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "paymentLinks.defaultTtlDays": defineSetting("03", "vendor", intRange(1, 180), 30, {
    label: defineMessage("Days a payment link stays open"),
    group: defineMessage("Store"),
  }),
} as const;
