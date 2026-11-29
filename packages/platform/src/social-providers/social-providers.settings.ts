import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "auth.socialPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 30, {
    label: defineMessage("Social sign-ins per IP each minute"),
    group: GROUP,
  }),
} as const;
