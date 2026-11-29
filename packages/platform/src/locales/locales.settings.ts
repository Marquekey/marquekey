import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting } from "../entries.ts";

const GROUP = defineMessage("Organization");

export const SETTINGS = {
  "locales.default": defineSetting("01", "vendor", z.enum(["en", "es", "pt-BR"]), "en", {
    label: defineMessage("Default language of emails and pages"),
    group: GROUP,
  }),
} as const;
