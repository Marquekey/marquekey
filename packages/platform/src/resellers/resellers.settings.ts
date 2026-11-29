import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Resellers");

export const SETTINGS = {
  "resellers.reportDueDay": defineSetting("07", "vendor", intRange(1, 28), 10, {
    label: defineMessage("Day of the month when the emission report of the previous month is due"),
    group: GROUP,
  }),
  "resellers.certificateWarnDays": defineSetting("07", "vendor", intRange(7, 120), 30, {
    label: defineMessage("Warn before a reseller certificate expires"),
    group: GROUP,
  }),
  "resellers.certificateDefaultDays": defineSetting("07", "vendor", intRange(30, 1_095), 365, {
    label: defineMessage("Life of a reseller certificate"),
    group: GROUP,
  }),
} as const;
