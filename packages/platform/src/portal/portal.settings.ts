import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Store");

export const SETTINGS = {
  "portal.changesPerCustomerPerHour": defineSetting("03", "instance", intRange(1, 600), 60, {
    label: defineMessage(
      "Plan change previews and changes, support and extension purchases a customer can start per hour",
    ),
    group: GROUP,
  }),
  "portal.keySendsPerCustomerPerHour": defineSetting("03", "instance", intRange(1, 60), 5, {
    label: defineMessage("License keys a customer can send to their email per hour"),
    group: GROUP,
  }),
  "portal.offlineUploadsPerCustomerPerHour": defineSetting("03", "instance", intRange(1, 600), 30, {
    label: defineMessage("Uploads of requests without network, single or in a batch, a customer can make per hour"),
    group: GROUP,
  }),
  "portal.invoicesListed": defineSetting("03", "instance", intRange(1, 100), 24, {
    label: defineMessage("Latest Stripe invoices shown to a customer per billing account"),
    group: GROUP,
  }),
  "portal.invoiceListsPerCustomerPerHour": defineSetting("03", "instance", intRange(1, 600), 30, {
    label: defineMessage("Invoice lists a customer can read from Stripe per hour"),
    group: GROUP,
  }),
  "portal.changeAnswerMinutes": defineSetting("03", "instance", intRange(5, 1440), 15, {
    label: defineMessage("Minutes a plan change waits for Stripe's answer before another change can start"),
    group: GROUP,
  }),
} as const;
