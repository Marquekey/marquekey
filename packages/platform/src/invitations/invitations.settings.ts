import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "invitations.ttlHours": defineSetting("01", "instance", intRange(1, 720), 168, {
    label: defineMessage("An invitation works for"),
    group: GROUP,
  }),
  "invitations.perIpPerMinute": defineSetting("01", "instance", intRange(1, 100), 10, {
    label: defineMessage("Invitations per IP each minute"),
    group: GROUP,
  }),
  "invitations.perEmailPerDay": defineSetting("01", "instance", intRange(1, 20), 3, {
    label: defineMessage("Invitations per email each day"),
    group: GROUP,
  }),
  "invitations.lookupPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 30, {
    label: defineMessage("Invitation lookups per IP each minute"),
    group: GROUP,
  }),
} as const;
