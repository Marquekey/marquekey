import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("License");

export const SETTINGS = {
  "license.serverUrl": defineSetting(
    "01",
    "instance",
    z.url({ protocol: /^https?$/ }).max(2_048),
    "https://licenses.marquekey.com",
    { label: defineMessage("License server of Marquekey"), group: GROUP },
  ),
  "ownLicense.expiringNoticeDays": defineSetting("01", "instance", intRange(1, 90), 30, {
    label: defineMessage("Warn before the license of Marquekey ends, in days"),
    group: GROUP,
  }),
} as const;
