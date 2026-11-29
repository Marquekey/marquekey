import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("High availability");

export const SETTINGS = {
  "ha.nodeStaleSeconds": defineSetting("07", "instance", intRange(30, 600), 60, {
    label: defineMessage("Seconds without a heartbeat before a node counts as gone"),
    group: GROUP,
  }),
  "ha.nodeForgetSeconds": defineSetting("07", "instance", intRange(3_600, 2_592_000), 86_400, {
    label: defineMessage("Seconds without a heartbeat before a node leaves the list"),
    group: GROUP,
  }),
} as const;
