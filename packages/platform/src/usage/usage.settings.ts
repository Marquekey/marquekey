import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Usage");

export const SETTINGS = {
  "usage.retentionMonths": defineSetting("01", "vendor", intRange(1, 24), 6, {
    label: defineMessage("Keep usage reports for"),
    group: GROUP,
  }),
  "usage.defaultPeriodDays": defineSetting("01", "vendor", intRange(1, 90), 30, {
    label: defineMessage("Days of usage shown by default"),
    group: GROUP,
  }),
  "usage.maxPeriodDays": defineSetting("01", "instance", intRange(1, 366), 93, {
    label: defineMessage("Longest period of usage a single query can read, in days"),
    group: GROUP,
  }),
  "usage.partitionsAheadMonths": defineSetting("01", "instance", intRange(1, 6), 2, {
    label: defineMessage("Create usage report partitions this many months ahead"),
    group: GROUP,
  }),
  "usage.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Usage reports removed per batch by the retention job"),
    group: GROUP,
  }),
  "usage.openBatchSize": defineSetting("06", "instance", intRange(50, 5_000), 500, {
    label: defineMessage("Licenses checked per batch when opening usage periods"),
    group: GROUP,
  }),
  "usage.rollupBatchSize": defineSetting("06", "instance", intRange(10, 2_000), 200, {
    label: defineMessage("Usage periods recomputed per transaction by the hourly rollup"),
    group: GROUP,
  }),
  "usage.alertsBatchSize": defineSetting("06", "instance", intRange(10, 5_000), 500, {
    label: defineMessage("Licenses checked per batch by the usage limit alerts"),
    group: GROUP,
  }),
  "usage.exportBatchSize": defineSetting("06", "instance", intRange(100, 5_000), 500, {
    label: defineMessage("Usage periods read per batch by the usage export"),
    group: GROUP,
  }),
  "usage.reportTopLicenses": defineSetting("06", "vendor", intRange(1, 100), 10, {
    label: defineMessage("Licenses listed in the usage report as the ones with the most excess"),
    group: GROUP,
  }),
  "usage.reportAnomalyRows": defineSetting("06", "vendor", intRange(1, 500), 50, {
    label: defineMessage("Periods with open anomalies read by the usage report"),
    group: GROUP,
  }),
  "usage.reportMaxMonths": defineSetting("06", "instance", intRange(1, 60), 24, {
    label: defineMessage("Most months a usage report can cover"),
    group: GROUP,
  }),
  "usage.chartActivations": defineSetting("06", "vendor", intRange(1, 50), 10, {
    label: defineMessage("Activations drawn in the daily usage chart of a period"),
    group: GROUP,
  }),
  "portal.usageLivePeriods": defineSetting("06", "vendor", intRange(10, 500), 100, {
    label: defineMessage("Periods in progress the portal shows for a license"),
    group: GROUP,
  }),
  "portal.usagePreviousPeriods": defineSetting("06", "vendor", intRange(1, 60), 12, {
    label: defineMessage("Closed periods the portal shows for a license"),
    group: GROUP,
  }),
} as const;
