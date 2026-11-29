import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Webhooks");

export const SETTINGS = {
  "webhooks.retryWindowSeconds": defineSetting(
    "01",
    "vendor",
    intRange(SECONDS.hour, 72 * SECONDS.hour),
    24 * SECONDS.hour,
    { label: defineMessage("Retry failed webhook deliveries for"), group: GROUP },
  ),
  "webhooks.maxPerMode": defineSetting("01", "vendor", intRange(1, 100), 20, {
    label: defineMessage("Webhooks allowed per mode"),
    group: GROUP,
  }),
  "webhooks.deliveryRetentionDays": defineSetting("01", "vendor", intRange(1, 365), 30, {
    label: defineMessage("Keep webhook deliveries for"),
    group: GROUP,
  }),
  "webhooks.secretOverlapSeconds": defineSetting(
    "01",
    "vendor",
    intRange(SECONDS.hour, 72 * SECONDS.hour),
    24 * SECONDS.hour,
    {
      label: defineMessage("Keep signing with the old secret after rotating it for"),
      group: GROUP,
    },
  ),
  "webhooks.timeoutSeconds": defineSetting("01", "instance", intRange(1, 60), 10, {
    label: defineMessage("Time a webhook delivery may take"),
    group: GROUP,
  }),
  "webhooks.lockSeconds": defineSetting("01", "instance", intRange(10, 600), 60, {
    label: defineMessage("Extra time a delivery stays claimed after its timeout"),
    group: GROUP,
  }),
  "webhooks.batchSize": defineSetting("01", "instance", intRange(1, 200), 20, {
    label: defineMessage("Deliveries sent per sweep"),
    group: GROUP,
  }),
  "webhooks.maxPerVendorPerSweep": defineSetting("01", "instance", intRange(1, 100), 5, {
    label: defineMessage("Deliveries of one vendor in flight at once"),
    group: GROUP,
  }),
  "webhooks.backoffBaseSeconds": defineSetting("01", "instance", intRange(5, SECONDS.hour), 30, {
    label: defineMessage("First wait before retrying a delivery"),
    group: GROUP,
  }),
  "webhooks.backoffMaxSeconds": defineSetting("01", "instance", intRange(60, SECONDS.day), 4 * SECONDS.hour, {
    label: defineMessage("Longest wait between retries"),
    group: GROUP,
  }),
  "webhooks.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Deliveries removed per batch by the retention job"),
    group: GROUP,
  }),
  "webhooks.allowPrivateTargets": defineSetting("01", "instance", z.boolean(), false, {
    label: defineMessage("Allow webhooks to private network addresses"),
    group: GROUP,
  }),
} as const;
