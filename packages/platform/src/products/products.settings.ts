import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Products and catalog");

export const SETTINGS = {
  "products.maxPerVendor": defineSetting("01", "instance", intRange(1, 1_000), 20, {
    label: defineMessage("Products per vendor"),
    group: GROUP,
    planControlled: true,
  }),
  "catalog.maxFeatures": defineSetting("01", "instance", intRange(1, 5_000), 500, {
    label: defineMessage("Features per product"),
    group: GROUP,
  }),
  "catalog.maxLimits": defineSetting("01", "instance", intRange(1, 1_000), 100, {
    label: defineMessage("Limits per product"),
    group: GROUP,
  }),
  "catalog.maxMetadataSchemaBytes": defineSetting("01", "instance", intRange(1_024, 262_144), 32_768, {
    label: defineMessage("Size of a metadata schema in bytes"),
    group: GROUP,
  }),
  "catalog.maxMetadataSchemaVersions": defineSetting("01", "instance", intRange(1, 1_000), 100, {
    label: defineMessage("Metadata schema versions per product"),
    group: GROUP,
  }),
  "catalog.inUseListSize": defineSetting("01", "instance", intRange(1, 200), 20, {
    label: defineMessage("Plans and licenses listed when an item is in use"),
    group: GROUP,
  }),
  "catalog.metadataMaxDepth": defineSetting("01", "instance", intRange(1, 16), 8, {
    label: defineMessage("Nesting depth of a metadata schema"),
    group: GROUP,
  }),
  "catalog.metadataMaxEnum": defineSetting("01", "instance", intRange(1, 1_000), 100, {
    label: defineMessage("Values of an enum in a metadata schema"),
    group: GROUP,
  }),
  "catalog.metadataMaxProperties": defineSetting("01", "instance", intRange(1, 1_000), 100, {
    label: defineMessage("Properties of an object in a metadata schema"),
    group: GROUP,
  }),
  "catalog.metadataMaxTextLength": defineSetting("01", "instance", intRange(32, 5_000), 500, {
    label: defineMessage("Length of a text in a metadata schema"),
    group: GROUP,
  }),
  "productHosts.pendingDays": defineSetting("01", "instance", intRange(1, 90), 7, {
    label: defineMessage("Days an unverified host is kept"),
    group: GROUP,
  }),
  "productHosts.recheckBatchSize": defineSetting("01", "instance", intRange(10, 1_000), 100, {
    label: defineMessage("Hosts checked per run of the daily check"),
    group: GROUP,
  }),
  "productHosts.maxPerProduct": defineSetting("01", "instance", intRange(1, 100), 10, {
    label: defineMessage("Own hosts per product"),
    group: GROUP,
  }),
  "productHosts.recheckFailures": defineSetting("01", "instance", intRange(1, 30), 3, {
    label: defineMessage("Failed daily checks before a host loses its verification"),
    group: GROUP,
  }),
  "productHosts.aliasGraceSeconds": defineSetting(
    "01",
    "instance",
    intRange(SECONDS.hour, 90 * SECONDS.day),
    7 * SECONDS.day,
    {
      label: defineMessage("Grace added to the expiry of documents when a host stays as an alias"),
      group: GROUP,
    },
  ),
  "productHosts.checksPerWindow": defineSetting("01", "instance", intRange(1, 100), 20, {
    label: defineMessage("Host checks in the window"),
    group: GROUP,
  }),
  "productHosts.checkWindowMinutes": defineSetting("01", "instance", intRange(1, 60), 10, {
    label: defineMessage("Window for host checks"),
    group: GROUP,
  }),
  "testData.purgeBatchSize": defineSetting("01", "instance", intRange(50, 5_000), 500, {
    label: defineMessage("Rows deleted per batch when clearing test data"),
    group: GROUP,
  }),
  "testData.purgeBatchesPerRun": defineSetting("01", "instance", intRange(1, 200), 20, {
    label: defineMessage("Batches per run of the test data job"),
    group: GROUP,
  }),
  "testData.purgeRetentionDays": defineSetting("01", "instance", intRange(1, 365), 30, {
    label: defineMessage("Days a finished test data purge stays listed"),
    group: GROUP,
  }),
} as const;
