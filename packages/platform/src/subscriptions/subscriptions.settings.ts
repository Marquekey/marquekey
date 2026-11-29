import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "subscriptions.syncRetryMaxMinutes": defineSetting("03", "instance", intRange(1, 1440), 60, {
    label: defineMessage("Longest wait between two tries to sync a Stripe subscription (minutes)"),
    group: defineMessage("Store"),
  }),
  "subscriptions.syncGiveUpHours": defineSetting("03", "instance", intRange(1, 168), 24, {
    label: defineMessage("Hours a Stripe subscription can fail to sync before the owner is told"),
    group: defineMessage("Store"),
  }),
  "subscriptions.endingNoticeDays": defineSetting("03", "vendor", intRange(2, 60), 7, {
    label: defineMessage("Days before a canceled subscription ends to email the customer"),
    group: defineMessage("Store"),
  }),
  "stripe.eventsKeptDays": defineSetting("03", "instance", intRange(7, 365), 30, {
    label: defineMessage("Days the ids of received Stripe events are kept to drop repeated deliveries"),
    group: defineMessage("Store"),
  }),
} as const;
