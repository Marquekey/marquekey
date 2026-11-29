import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Advanced reports");

export const SETTINGS = {
  "reports.advanced.ttlHours": defineSetting("07", "vendor", intRange(1, 720), 168, {
    label: defineMessage("Hours an advanced report file stays available"),
    group: GROUP,
  }),
  "reports.advanced.maxMonths": defineSetting("07", "vendor", intRange(1, 60), 24, {
    label: defineMessage("Most months an advanced report looks back"),
    group: GROUP,
  }),
  "reports.advanced.maxSchedules": defineSetting("07", "vendor", intRange(1, 100), 20, {
    label: defineMessage("Most scheduled advanced reports"),
    group: GROUP,
  }),
  "reports.advanced.maxRecipients": defineSetting("07", "vendor", intRange(1, 50), 10, {
    label: defineMessage("Most recipients of a scheduled advanced report"),
    group: GROUP,
  }),
} as const;
