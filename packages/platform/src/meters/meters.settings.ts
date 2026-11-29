import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Metering");

export const SETTINGS = {
  "metering.staleAfterDays": defineSetting("06", "vendor", intRange(0, 30), 3, {
    label: defineMessage("Days an activation keeps counting its last value after it stops reporting"),
    group: GROUP,
  }),
  "metering.previewDaysBefore": defineSetting("06", "vendor", intRange(0, 30), 7, {
    label: defineMessage("Days before renewal that the usage preview is emailed, 0 for no email"),
    group: GROUP,
  }),
  "metering.offlinePolicy": defineSetting("06", "vendor", z.enum(["carry_last", "skip"]), "carry_last", {
    label: defineMessage(
      "What a period with no reports from a license without network counts as: its last peak or nothing",
    ),
    group: GROUP,
  }),
  "metering.lateReportGraceHours": defineSetting("06", "vendor", intRange(0, 168), 48, {
    label: defineMessage("Hours after a period closes that late reports are still counted"),
    group: GROUP,
  }),
  "metering.anomalyDropPercent": defineSetting("06", "vendor", intRange(10, 100), 80, {
    label: defineMessage("Drop of usage, in percent, that is flagged as an anomaly"),
    group: GROUP,
  }),
  "metering.retryWindowHours": defineSetting("06", "vendor", intRange(1, 168), 72, {
    label: defineMessage("Hours that a failed usage invoice is retried"),
    group: GROUP,
  }),
  "metering.disputeHoldHours": defineSetting("06", "vendor", intRange(1, 168), 72, {
    label: defineMessage("Hours that a disputed period waits before it is billed"),
    group: GROUP,
  }),
  "metering.invoiceDaysUntilDue": defineSetting("06", "vendor", intRange(1, 60), 14, {
    label: defineMessage("Days to pay a separate usage invoice"),
    group: GROUP,
  }),
} as const;
