import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Store");

export const SETTINGS = {
  "store.renewalMarginDays": defineSetting("03", "vendor", intRange(1, 14), 3, {
    label: defineMessage("Days before the end of a period that a renewal is charged"),
    group: GROUP,
  }),
  "store.magicLinkTtlMinutes": defineSetting("03", "vendor", intRange(5, 60), 15, {
    label: defineMessage("Lifetime of a customer sign-in link"),
    group: GROUP,
  }),
  "store.sessionTtlDays": defineSetting("03", "vendor", intRange(1, 90), 14, {
    label: defineMessage("Lifetime of a customer session"),
    group: GROUP,
  }),
  "store.checkoutSessionTtlMinutes": defineSetting("03", "vendor", intRange(30, 1_440), 60, {
    label: defineMessage("Lifetime of a checkout session"),
    group: GROUP,
  }),
  "store.maxSubscriptionInstances": defineSetting("03", "vendor", intRange(1, 10_000), 50, {
    label: defineMessage("Most instances in one store purchase"),
    group: GROUP,
  }),
  "store.contactSalesMaxEmails": defineSetting("03", "vendor", intRange(1, 20), 5, {
    label: defineMessage("Most email addresses that receive contact sales requests"),
    group: GROUP,
  }),
  "dunning.suspendAfterDays": defineSetting("03", "vendor", intRange(1, 60).nullable(), null, {
    label: defineMessage("Days of failed payment before a license is suspended"),
    group: GROUP,
  }),
  "portal.showUsage": defineSetting("03", "vendor", z.boolean(), true, {
    label: defineMessage("Show usage in the customer portal"),
    group: GROUP,
  }),
} as const;
