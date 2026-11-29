import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "auth.passwordMinLength": defineSetting("01", "instance", intRange(8, 128), 12, {
    label: defineMessage("Shortest password"),
    group: GROUP,
  }),
  "auth.passwordResetPerIpPerMinute": defineSetting("01", "instance", intRange(1, 100), 10, {
    label: defineMessage("Password resets per IP each minute"),
    group: GROUP,
  }),
  "auth.passwordResetPerAccountPerHour": defineSetting("01", "instance", intRange(1, 20), 3, {
    label: defineMessage("Password resets per account each hour"),
    group: GROUP,
  }),
  "auth.passwordResetLinkMinutes": defineSetting("01", "instance", intRange(10, 1_440), 60, {
    label: defineMessage("A password reset link works for"),
    group: GROUP,
  }),
} as const;
