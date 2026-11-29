import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: ["emission_report.received", "emission_report.invalid", "emission_report.missing"],
  internal: [],
});
