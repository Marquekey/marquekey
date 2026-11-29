import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("License documents");

export const DOCUMENT_SECONDS_MIN = SECONDS.hour;
export const DOCUMENT_SECONDS_MAX = 400 * SECONDS.day;
export const GRACE_SECONDS_MAX = 90 * SECONDS.day;
export const NOTICE_DAYS_MAX = 90;
export const BULK_MAX_LICENSES_CEILING = 10_000;

export const SETTINGS = {
  "documents.defaultSeconds": defineSetting(
    "01",
    "vendor",
    intRange(DOCUMENT_SECONDS_MIN, DOCUMENT_SECONDS_MAX),
    30 * SECONDS.day,
    { label: defineMessage("Life of a license document"), group: GROUP },
  ),
  "documents.graceDefaultSeconds": defineSetting("01", "vendor", intRange(0, GRACE_SECONDS_MAX), 14 * SECONDS.day, {
    label: defineMessage("Grace after a document expires"),
    group: GROUP,
  }),
  "documents.renewAfterFraction": defineSetting("01", "vendor", z.number().min(0.2).max(0.9), 0.5, {
    label: defineMessage("Renew when this share of the life has passed"),
    group: GROUP,
  }),
  "licenses.jobBatchSize": defineSetting("01", "instance", intRange(10, 10_000), 500, {
    label: defineMessage("Licenses handled per batch by the expiry jobs"),
    group: GROUP,
  }),
  "licenses.expiredLookbackDays": defineSetting("01", "instance", intRange(1, 90), 7, {
    label: defineMessage("Days back the expiry job looks for ended contracts"),
    group: GROUP,
  }),
  "licenses.bulkMaxLicenses": defineSetting("01", "instance", intRange(1, BULK_MAX_LICENSES_CEILING), 1_000, {
    label: defineMessage("Licenses a bulk operation may touch"),
    group: GROUP,
  }),
  "licenses.bulkPreviewSeconds": defineSetting("01", "instance", intRange(60, SECONDS.hour), 10 * SECONDS.minute, {
    label: defineMessage("Life of a bulk operation preview"),
    group: GROUP,
  }),
  "licenses.bulkRetentionDays": defineSetting("01", "instance", intRange(7, 365), 90, {
    label: defineMessage("Days a finished or expired bulk operation is kept"),
    group: GROUP,
  }),
  "license.expiringNoticeDays": defineSetting(
    "01",
    "vendor",
    z.array(intRange(1, NOTICE_DAYS_MAX)).min(1).max(5),
    [30, 7, 1],
    {
      label: defineMessage("Notify before a license expires, in days"),
      group: GROUP,
    },
  ),
} as const;
