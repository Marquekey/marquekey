import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Store");

export const SETTINGS = {
  "store.signInPerIpPerHour": defineSetting("03", "instance", intRange(5, 600), 30, {
    label: defineMessage("Customer sign-in attempts per IP address per hour"),
    group: GROUP,
  }),
  "store.magicLinkPerEmailPerHour": defineSetting("03", "instance", intRange(1, 20), 5, {
    label: defineMessage("Customer sign-in links per email address per hour"),
    group: GROUP,
  }),
  "store.oauthStateTtlMinutes": defineSetting("03", "instance", intRange(5, 60), 10, {
    label: defineMessage("Minutes a customer has to finish signing in with Google or GitHub"),
    group: GROUP,
  }),
} as const;
