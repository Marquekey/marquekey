import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "roles.maxPerVendor": defineSetting("07", "vendor", intRange(1, 500), 50, {
    label: defineMessage("Custom roles a vendor can have"),
    group: defineMessage("Organization"),
  }),
} as const;
