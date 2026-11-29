import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Instance");

export const SETTINGS = {
  "rateLimit.tlsAllowedPerIpPerMinute": defineSetting("01", "instance", intRange(60, 6_000), 600, {
    label: defineMessage("Certificate checks per IP each minute"),
    group: GROUP,
  }),
  "security.tlsAskSecretMinLength": defineSetting("01", "instance", intRange(32, 256), 32, {
    label: defineMessage("Shortest secret of the certificate check"),
    group: GROUP,
  }),
} as const;
