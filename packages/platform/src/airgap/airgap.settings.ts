import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Air-gapped activations");
const MIB = 1024 * 1024;

export const SETTINGS = {
  "airgapped.batchMaxRequests": defineSetting("07", "vendor", intRange(10, 10_000), 1_000, {
    label: defineMessage("Requests per air-gapped batch"),
    group: GROUP,
  }),
  "airgapped.batchMaxBytes": defineSetting("07", "instance", intRange(MIB, 256 * MIB), 32 * MIB, {
    label: defineMessage("Largest air-gapped batch upload in bytes"),
    group: GROUP,
  }),
  "airgapped.documentMaxSeconds": defineSetting("07", "vendor", intRange(86_400, 94_608_000), 31_536_000, {
    label: defineMessage("Longest document for an air-gapped instance"),
    group: GROUP,
  }),
  "airgapped.relayRenewSeconds": defineSetting("07", "vendor", intRange(60, 86_400), 3_600, {
    label: defineMessage("How often an instance calls its relay"),
    group: GROUP,
  }),
  "airgapped.relayWarnSeconds": defineSetting("07", "vendor", intRange(3_600, 604_800), 432_000, {
    label: defineMessage("Age of a pending relay request that raises a warning"),
    group: GROUP,
  }),
  "airgapped.relayMaxInstances": defineSetting("07", "vendor", intRange(100, 1_000_000), 10_000, {
    label: defineMessage("Instances and activations a relay keeps"),
    group: GROUP,
  }),
} as const;
