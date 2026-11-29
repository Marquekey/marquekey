import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "providers.syncRetryWindowHours": defineSetting("08", "vendor", intRange(1, 168), 72, {
    label: defineMessage("Hours back the daily sweep reads each external payment source"),
    group: defineMessage("Store"),
  }),
} as const;
