import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "events.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Events removed per batch by the retention job"),
    group: defineMessage("Organization"),
  }),
  "events.partitionsAheadMonths": defineSetting("01", "instance", intRange(1, 6), 2, {
    label: defineMessage("Create event partitions this many months ahead"),
    group: defineMessage("Organization"),
  }),
} as const;
