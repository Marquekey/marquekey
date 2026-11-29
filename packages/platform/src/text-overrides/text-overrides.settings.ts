import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const TEXT_LANGUAGES_MAX = 100;

const GROUP = defineMessage("Texts");

export const SETTINGS = {
  "texts.maxCharacters": defineSetting("03", "instance", intRange(20, 2_000), 500, {
    label: defineMessage("Longest custom text of the store, the portal and the SDK"),
    group: GROUP,
  }),
  "texts.maxLanguages": defineSetting("03", "instance", intRange(1, TEXT_LANGUAGES_MAX), 12, {
    label: defineMessage("Languages a text written by the vendor can have"),
    group: GROUP,
  }),
} as const;
