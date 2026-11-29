import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Plan quotas");

export const SETTINGS = {
  "quotas.emailsPerMonth": defineSetting("05", "plan", intRange(0, 10_000_000), 1_000, {
    label: defineMessage("Emails per month through the mail server of the instance"),
    group: GROUP,
    planControlled: true,
  }),
  "quotas.apiRequestsPerMinute": defineSetting("05", "plan", intRange(60, 60_000), 120, {
    label: defineMessage("API requests per minute"),
    group: GROUP,
    planControlled: true,
  }),
  "quotas.webhookDeliveriesPerMinute": defineSetting("05", "plan", intRange(10, 10_000), 60, {
    label: defineMessage("Webhook deliveries per minute"),
    group: GROUP,
    planControlled: true,
  }),
  "quotas.instanceRequestsPerMinutePerProduct": defineSetting("05", "plan", intRange(100, 100_000), 600, {
    label: defineMessage("Activations of new instances per minute and product"),
    group: GROUP,
    planControlled: true,
  }),
  "quotas.importRowsPerJob": defineSetting("05", "plan", intRange(1_000, 5_000_000), 100_000, {
    label: defineMessage("Rows per import"),
    group: GROUP,
    planControlled: true,
  }),
  "cloud.activations.newPerLicensePerMinute": defineSetting("05", "instance", intRange(1, 100_000), 60, {
    label: defineMessage("Activations of new instances per minute and license"),
    group: defineMessage("Activations"),
  }),
} as const;
