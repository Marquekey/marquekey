import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "texts.maxCharacters": defineSetting("03", "instance", intRange(20, 2_000), 500, {
    label: defineMessage("Longest custom text of the store, the portal and the SDK"),
    group: defineMessage("Texts"),
  }),
} as const;
