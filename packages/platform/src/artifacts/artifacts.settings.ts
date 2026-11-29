import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Downloads and artifacts");
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export const SETTINGS = {
  "artifacts.urlTtlSeconds": defineSetting("08", "vendor", intRange(30, 3_600), 300, {
    label: defineMessage("Seconds a download URL stays valid"),
    group: GROUP,
  }),
  "artifacts.uploadUrlTtlSeconds": defineSetting("08", "vendor", intRange(60, 86_400), 3_600, {
    label: defineMessage("Seconds an upload URL stays valid"),
    group: GROUP,
  }),
  "artifacts.maxFileBytes": defineSetting("08", "instance", intRange(MIB, 20 * GIB), 2 * GIB, {
    label: defineMessage("Largest file of a release, in bytes"),
    group: GROUP,
  }),
  "artifacts.downloadsPerLicensePerHour": defineSetting("08", "vendor", intRange(1, 1_000), 60, {
    label: defineMessage("Downloads per license per hour"),
    group: GROUP,
  }),
  "artifacts.downloadLogRetentionDays": defineSetting("08", "vendor", intRange(30, 730), 180, {
    label: defineMessage("Days the download log is kept"),
    group: GROUP,
  }),
  "artifacts.manifestDocumentDays": defineSetting("08", "vendor", intRange(1, 400), 30, {
    label: defineMessage("Days a signed release manifest lasts"),
    group: GROUP,
  }),
  "artifacts.publicPerIpPerMinute": defineSetting("08", "instance", intRange(1, 1_000), 30, {
    label: defineMessage("Public release requests per IP per minute"),
    group: GROUP,
  }),
  "artifacts.instanceReleasesMax": defineSetting("08", "instance", intRange(10, 1_000), 100, {
    label: defineMessage("Releases looked at when answering what a license can download"),
    group: GROUP,
  }),
  "artifacts.verifySampleSize": defineSetting("08", "instance", intRange(1, 50), 5, {
    label: defineMessage("Existing files checked when the storage changes"),
    group: GROUP,
  }),
  "artifacts.purgeBatchSize": defineSetting("08", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Download log rows removed per batch"),
    group: GROUP,
  }),
  "artifacts.resignBatchSize": defineSetting("08", "instance", intRange(10, 1_000), 100, {
    label: defineMessage("Releases signed again per batch"),
    group: GROUP,
  }),
} as const;
