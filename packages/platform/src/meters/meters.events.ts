import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("06", {
  webhook: [
    "meter.created",
    "meter.updated",
    "meter.archived",
    "usage_alert_rule.created",
    "usage_alert_rule.updated",
    "usage_alert_rule.deleted",
    "usage.period_closed",
    "usage.invoiced",
    "usage.overridden",
    "usage.override_removed",
    "usage.disputed",
    "usage.dispute_resolved",
    "usage.threshold_reached",
    "usage.anomaly",
    "usage.invoice_failed",
  ],
  internal: ["usage.period_opened", "usage.retried"],
});
