import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "auth.secondFactorPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 20, {
    label: defineMessage("Second factor attempts per IP each minute"),
    group: GROUP,
  }),
  "auth.secondFactorPerAccountPerWindow": defineSetting("01", "instance", intRange(3, 50), 5, {
    label: defineMessage("Second factor attempts per account in the window"),
    group: GROUP,
  }),
  "auth.secondFactorWindowMinutes": defineSetting("01", "instance", intRange(1, 60), 5, {
    label: defineMessage("Window for second factor attempts"),
    group: GROUP,
  }),
  "auth.secondFactorPendingSeconds": defineSetting("01", "instance", intRange(60, 1_800), 600, {
    label: defineMessage("Time to enter the second factor"),
    group: GROUP,
  }),
} as const;
