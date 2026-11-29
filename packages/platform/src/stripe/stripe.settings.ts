import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "stripe.connectStateTtlMinutes": defineSetting("03", "instance", intRange(5, 60), 10, {
    label: defineMessage("Minutes a Stripe Connect authorization can take"),
    group: defineMessage("Store"),
  }),
} as const;
