import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("SSO");

export const SETTINGS = {
  "sso.requestMinutes": defineSetting("07", "instance", intRange(2, 30), 10, {
    label: defineMessage("Minutes an SSO sign-in can take at the identity provider"),
    group: GROUP,
  }),
  "sso.flowsPerIpPerMinute": defineSetting("07", "instance", intRange(5, 600), 30, {
    label: defineMessage("SSO sign-in steps per IP address per minute"),
    group: GROUP,
  }),
  "sso.discoveriesPerIpPerMinute": defineSetting("07", "instance", intRange(5, 600), 30, {
    label: defineMessage("SSO discoveries by email per IP address per minute"),
    group: GROUP,
  }),
  "sso.jwksCacheConnections": defineSetting("07", "instance", intRange(10, 10_000), 500, {
    label: defineMessage("OIDC connections whose signing keys stay in memory"),
    group: GROUP,
  }),
} as const;
