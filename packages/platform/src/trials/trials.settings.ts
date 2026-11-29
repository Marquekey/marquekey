import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Trials");

export const SETTINGS = {
  "trials.defaultDays": defineSetting("03", "vendor", intRange(1, 90), 14, {
    label: defineMessage("Days of a trial"),
    group: GROUP,
  }),
  "trials.selfExtensionDays": defineSetting("03", "vendor", intRange(0, 90), 14, {
    label: defineMessage("Days a customer can extend a trial once"),
    group: GROUP,
  }),
  "trials.selfExtensionWindowDays": defineSetting("03", "vendor", intRange(1, 365), 30, {
    label: defineMessage("Days after the end of a trial that the customer can still extend it"),
    group: GROUP,
  }),
  "trials.salesMaxExtensionDays": defineSetting("03", "vendor", intRange(0, 730), 365, {
    label: defineMessage("Most days sales can add to a trial"),
    group: GROUP,
  }),
  "trials.maxPerIpPerDay": defineSetting("03", "instance", intRange(1, 100), 3, {
    label: defineMessage("Trials per address and day"),
    group: GROUP,
  }),
  "trials.requestMaxAgeMinutes": defineSetting("03", "vendor", intRange(5, 60), 30, {
    label: defineMessage("Age of a trial request from the product"),
    group: GROUP,
  }),
  "trials.endingNoticeDays": defineSetting("03", "vendor", intRange(1, 30), 5, {
    label: defineMessage("Days before the end of a trial that the customer is told"),
    group: GROUP,
  }),
} as const;
