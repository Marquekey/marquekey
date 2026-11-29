import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Developers");

export const SETTINGS = {
  "requestLogs.retentionDays": defineSetting("02", "instance", intRange(1, 90), 7, {
    label: defineMessage("Keep request logs of test mode for (days)"),
    group: GROUP,
  }),
  "requestLogs.partitionsAheadDays": defineSetting("02", "instance", intRange(1, 14), 2, {
    label: defineMessage("Create request log partitions this many days ahead"),
    group: GROUP,
  }),
} as const;
