import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Updates");

export const SETTINGS = {
  "updates.enabled": defineSetting("U", "instance", z.boolean(), true, {
    label: defineMessage("Check for new versions of Marquekey"),
    group: GROUP,
  }),
  "updates.checkIntervalMinutes": defineSetting("U", "instance", intRange(15, 1_440), 60, {
    label: defineMessage("Minutes between checks for a new version"),
    group: GROUP,
  }),
  "updates.requestTimeoutSeconds": defineSetting("U", "instance", intRange(5, 60), 10, {
    label: defineMessage("Longest wait for the release manifest"),
    group: GROUP,
  }),
  "updates.failedChecksBeforeNotice": defineSetting("U", "instance", intRange(3, 500), 24, {
    label: defineMessage("Failed checks in a row before notifying the operator"),
    group: GROUP,
  }),
  "updates.statusPollSeconds": defineSetting("U", "instance", intRange(2, 60), 5, {
    label: defineMessage("Seconds between reads of the update status"),
    group: GROUP,
  }),
  "updates.pickupTimeoutMinutes": defineSetting("U", "instance", intRange(2, 60), 10, {
    label: defineMessage("Fail an update the server does not pick up after"),
    group: GROUP,
  }),
  "updates.startTimeoutSeconds": defineSetting("U", "instance", intRange(60, 1_800), 300, {
    label: defineMessage("Longest wait for the new version to start"),
    group: GROUP,
  }),
  "updates.stuckAfterMinutes": defineSetting("U", "instance", intRange(5, 240), 30, {
    label: defineMessage("Call an update stuck when its status stops changing for"),
    group: GROUP,
  }),
  "updates.hostUnitStaleHours": defineSetting("U", "instance", intRange(2, 720), 48, {
    label: defineMessage("Treat the update unit of the server as gone after"),
    group: GROUP,
  }),
} as const;
