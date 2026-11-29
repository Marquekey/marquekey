import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Data export and import");

export const SETTINGS = {
  "dataImports.maxUploadMegabytes": defineSetting("05", "instance", intRange(1, 2_048), 100, {
    label: defineMessage("Largest file a vendor can upload to import, in megabytes"),
    group: GROUP,
  }),
  "dataImports.maxUncompressedMegabytes": defineSetting("05", "instance", intRange(1, 65_536), 2_048, {
    label: defineMessage("Largest export of Marquekey an import unpacks, in megabytes"),
    group: GROUP,
  }),
  "dataImports.uploadsPerHour": defineSetting("05", "instance", intRange(1, 1_000), 20, {
    label: defineMessage("Imports a vendor can upload per hour"),
    group: GROUP,
  }),
  "dataImports.maxReadyPerVendor": defineSetting("05", "instance", intRange(1, 100), 5, {
    label: defineMessage("Validated imports a vendor can keep waiting to be applied"),
    group: GROUP,
  }),
  "dataImports.maxConcurrent": defineSetting("05", "instance", intRange(1, 8), 2, {
    label: defineMessage("Exports of Marquekey the instance unpacks at the same time to import them"),
    group: GROUP,
  }),
  "dataImports.retentionDays": defineSetting("05", "instance", intRange(1, 90), 7, {
    label: defineMessage("Keep validated imports that were not applied for"),
    group: GROUP,
  }),
  "dataExports.leaseMinutes": defineSetting("05", "instance", intRange(5, 1_440), 60, {
    label: defineMessage("Minutes an export can run before another worker takes it again"),
    group: GROUP,
  }),
  "dataExports.maxAttempts": defineSetting("05", "instance", intRange(1, 5), 2, {
    label: defineMessage("Times an interrupted export is tried before it fails"),
    group: GROUP,
  }),
} as const;
