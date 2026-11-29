import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Backups");

export const SETTINGS = {
  "storageDestinations.max": defineSetting("01", "instance", intRange(1, 50), 10, {
    label: defineMessage("Storage destinations"),
    group: GROUP,
  }),
  "storageDestinations.allowPrivateAddresses": defineSetting("01", "instance", z.boolean(), false, {
    label: defineMessage("Allow storage destinations on private networks"),
    group: GROUP,
  }),
  "storageDestinations.requestTimeoutSeconds": defineSetting("01", "instance", intRange(30, 3_600), 300, {
    label: defineMessage("Longest request to a storage destination"),
    group: GROUP,
  }),
} as const;
