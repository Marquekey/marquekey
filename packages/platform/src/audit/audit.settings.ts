import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Organization");
const ADVANCED = defineMessage("Advanced audit");

export const SETTINGS = {
  "events.retentionDays": defineSetting("01", "vendor", intRange(90, 730), 365, {
    label: defineMessage("Keep events for"),
    group: GROUP,
    planControlled: true,
  }),
  "audit.advanced.maxRetentionDays": defineSetting("07", "vendor", intRange(731, 3_650), 2_555, {
    label: defineMessage("Longest retention of the audit"),
    group: ADVANCED,
  }),
  "audit.export.ttlHours": defineSetting("07", "vendor", intRange(1, 168), 72, {
    label: defineMessage("Hours an audit export stays available"),
    group: ADVANCED,
  }),
  "audit.export.maxEvents": defineSetting("07", "vendor", intRange(1_000, 500_000), 50_000, {
    label: defineMessage("Most events in one audit export"),
    group: ADVANCED,
  }),
  "audit.chain.verifyMaxDays": defineSetting("07", "vendor", intRange(1, 3_650), 90, {
    label: defineMessage("Most days in one check of the audit hash chain"),
    group: ADVANCED,
  }),
  "audit.chain.verifiesPerVendorPerHour": defineSetting("07", "instance", intRange(1, 600), 10, {
    label: defineMessage("Checks of the audit hash chain per organization per hour"),
    group: ADVANCED,
  }),
} as const;
