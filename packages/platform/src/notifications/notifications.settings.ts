import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Notifications");

export const SETTINGS = {
  "notifications.pageSize": defineSetting("01", "instance", intRange(5, 100), 20, {
    label: defineMessage("Notifications per page"),
    group: GROUP,
  }),
  "notifications.recentDays": defineSetting("01", "instance", intRange(1, 90), 30, {
    label: defineMessage("A notification shows its age in words for"),
    group: GROUP,
  }),
  "notifications.titleMaxCharacters": defineSetting("01", "instance", intRange(40, 500), 200, {
    label: defineMessage("Longest notification title"),
    group: GROUP,
  }),
  "notifications.textMaxCharacters": defineSetting("01", "instance", intRange(200, 4_000), 1_000, {
    label: defineMessage("Longest notification text"),
    group: GROUP,
  }),
  "notifications.inboxRetentionDays": defineSetting("01", "instance", intRange(7, 365), 90, {
    label: defineMessage("Keep notifications for"),
    group: GROUP,
  }),
  "notifications.maxPerPerson": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Notifications kept per person"),
    group: GROUP,
  }),
  "notifications.emailWindowSeconds": defineSetting("01", "instance", intRange(60, SECONDS.hour), 300, {
    label: defineMessage("Shortest time between two notification emails"),
    group: GROUP,
  }),
  "notifications.emailGroupWaitSeconds": defineSetting("01", "instance", intRange(0, 600), 60, {
    label: defineMessage("Wait to group related notifications in one email"),
    group: GROUP,
  }),
  "notifications.dailyDigestHourUtc": defineSetting("01", "instance", intRange(0, 23), 9, {
    label: defineMessage("Hour of the day (UTC) when daily digests are emailed"),
    group: GROUP,
  }),
  "notifications.emailMaxPerDigest": defineSetting("01", "instance", intRange(5, 200), 50, {
    label: defineMessage("Notifications listed in one email"),
    group: GROUP,
  }),
  "notifications.deliveryRetentionDays": defineSetting("01", "instance", intRange(7, 365), 30, {
    label: defineMessage("Keep email delivery records for"),
    group: GROUP,
  }),
  "notifications.fanoutMaxAttempts": defineSetting("01", "instance", intRange(1, 20), 5, {
    label: defineMessage("Attempts to notify about an event before giving up"),
    group: GROUP,
  }),
} as const;
