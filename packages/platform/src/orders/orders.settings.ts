import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "store.checkoutsPerCustomerPerHour": defineSetting("03", "instance", intRange(1, 600), 20, {
    label: defineMessage("Checkouts a customer can start per hour"),
    group: defineMessage("Store"),
  }),
  "orders.reconcileAfterMinutes": defineSetting("03", "instance", intRange(5, 1440), 30, {
    label: defineMessage("Minutes after a checkout expires before an order still waiting is checked with Stripe"),
    group: defineMessage("Store"),
  }),
} as const;
