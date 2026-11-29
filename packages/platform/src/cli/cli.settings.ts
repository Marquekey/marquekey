import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "cli.sessionMaxAgeDays": defineSetting("02", "instance", intRange(1, 90), 30, {
    label: defineMessage("Longest CLI session in test mode (days)"),
    group: GROUP,
  }),
  "cli.sessionIdleDays": defineSetting("02", "instance", intRange(1, 30), 7, {
    label: defineMessage("Sign out a CLI session after inactivity (days)"),
    group: GROUP,
  }),
  "cli.liveSessionMaxAgeHours": defineSetting("02", "instance", intRange(1, 72), 12, {
    label: defineMessage("Longest CLI session with live access (hours)"),
    group: GROUP,
  }),
  "cli.loginTtlSeconds": defineSetting("02", "instance", intRange(300, 900), 600, {
    label: defineMessage("A CLI sign-in waits for its approval for (seconds)"),
    group: GROUP,
  }),
  "cli.loginStartsPerIpPerMinute": defineSetting("02", "instance", intRange(1, 600), 10, {
    label: defineMessage("CLI sign-ins started per IP each minute"),
    group: GROUP,
  }),
  "cli.reauthStartsPerPersonPerMinute": defineSetting("02", "instance", intRange(1, 600), 10, {
    label: defineMessage("CLI confirmations a person can ask for each minute"),
    group: GROUP,
  }),
  "cli.loginCodeAttemptsPerMinute": defineSetting("02", "instance", intRange(1, 60), 10, {
    label: defineMessage("CLI sign-in codes a person can try each minute"),
    group: GROUP,
  }),
} as const;
