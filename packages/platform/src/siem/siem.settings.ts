import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("SIEM export");

export const SETTINGS = {
  "siem.batchSize": defineSetting("07", "vendor", intRange(10, 5_000), 500, {
    label: defineMessage("Events per SIEM delivery"),
    group: GROUP,
  }),
  "siem.retryMaxMinutes": defineSetting("07", "vendor", intRange(10, 10_080), 1_440, {
    label: defineMessage("Minutes a failing SIEM delivery keeps retrying"),
    group: GROUP,
  }),
  "siem.lagSeconds": defineSetting("07", "vendor", intRange(30, 600), 120, {
    label: defineMessage("Seconds the SIEM export waits behind the newest events"),
    group: GROUP,
  }),
  "siem.backoffBaseSeconds": defineSetting("07", "vendor", intRange(5, 3_600), 30, {
    label: defineMessage("Seconds before the first retry of a failed SIEM delivery"),
    group: GROUP,
  }),
  "siem.backoffMaxSeconds": defineSetting("07", "vendor", intRange(60, 86_400), 3_600, {
    label: defineMessage("Longest wait between retries of a failed SIEM delivery"),
    group: GROUP,
  }),
  "siem.maxDestinations": defineSetting("07", "vendor", intRange(1, 50), 10, {
    label: defineMessage("SIEM destinations a vendor can have"),
    group: GROUP,
  }),
} as const;
