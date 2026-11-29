import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const CRON = z
  .string()
  .max(100)
  .regex(/^\S+(\s+\S+){4}$/);

const GROUP = defineMessage("Backups");

export const SETTINGS = {
  "backups.schedule": defineSetting("01", "instance", CRON, "0 3 * * *", {
    label: defineMessage("Backup schedule (cron, UTC)"),
    group: GROUP,
  }),
  "backups.retentionCount": defineSetting("01", "instance", intRange(1, 365), 14, {
    label: defineMessage("Backups to keep"),
    group: GROUP,
  }),
  "backups.maxDestinations": defineSetting("01", "instance", intRange(1, 10), 3, {
    label: defineMessage("Backup destinations"),
    group: GROUP,
  }),
  "backups.copyMaxAttempts": defineSetting("01", "instance", intRange(1, 20), 5, {
    label: defineMessage("Attempts to copy a backup to a destination"),
    group: GROUP,
  }),
  "backups.copyRetryMinutes": defineSetting("01", "instance", intRange(1, 1_440), 15, {
    label: defineMessage("Wait between attempts to copy a backup"),
    group: GROUP,
  }),
  "backups.copyStaleMinutes": defineSetting("01", "instance", intRange(3, 240), 15, {
    label: defineMessage("Retry a copy whose upload stopped reporting progress after"),
    group: GROUP,
  }),
  "backups.dumpTimeoutMinutes": defineSetting("01", "instance", intRange(5, 720), 120, {
    label: defineMessage("Longest dump of the database"),
    group: GROUP,
  }),
  "backups.restoreTimeoutMinutes": defineSetting("01", "instance", intRange(5, 1_440), 240, {
    label: defineMessage("Longest restore of the database"),
    group: GROUP,
  }),
  "backups.interruptedAfterMinutes": defineSetting("01", "instance", intRange(10, 2_880), 240, {
    label: defineMessage("Mark a running backup as interrupted after"),
    group: GROUP,
  }),
  "backups.catchUpAfterMinutes": defineSetting("01", "instance", intRange(5, 1_440), 60, {
    label: defineMessage("Call a scheduled backup a catch-up when it starts this late"),
    group: GROUP,
  }),
} as const;
