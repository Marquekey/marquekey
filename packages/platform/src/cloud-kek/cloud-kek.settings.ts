import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "cloud.kek.rotateBatchSize": defineSetting("05", "instance", intRange(10, 10_000), 500, {
    label: defineMessage("Secrets re-encrypted in each batch when a data key rotates"),
    group: defineMessage("Cloud"),
  }),
} as const;
