import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "auth.sessionIdleMinutes": defineSetting("01", "instance", intRange(15, 10_080), 720, {
    label: defineMessage("Sign out after inactivity"),
    group: GROUP,
  }),
  "auth.reauthMinutes": defineSetting("01", "instance", intRange(1, 30), 5, {
    label: defineMessage("A confirmed sign-in counts for"),
    group: GROUP,
  }),
  "auth.loginPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 20, {
    label: defineMessage("Sign-in attempts per IP each minute"),
    group: GROUP,
  }),
  "auth.lockoutAttempts": defineSetting("01", "instance", intRange(3, 50), 10, {
    label: defineMessage("Failed attempts before an account locks"),
    group: GROUP,
  }),
  "auth.lockoutMinutes": defineSetting("01", "instance", intRange(1, 1_440), 15, {
    label: defineMessage("An account stays locked for"),
    group: GROUP,
  }),
  "auth.reauthPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 20, {
    label: defineMessage("Sign-in confirmations per IP each minute"),
    group: GROUP,
  }),
  "auth.sessionTtlHours": defineSetting("01", "instance", intRange(1, 168), 12, {
    label: defineMessage("Longest dashboard session"),
    group: GROUP,
  }),
  "auth.expiredRetentionDays": defineSetting("01", "instance", intRange(1, 365), 30, {
    label: defineMessage("Keep expired sessions, checks and invitations for"),
    group: GROUP,
  }),
} as const;
