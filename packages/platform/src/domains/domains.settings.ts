import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "domains.checksPerWindow": defineSetting("01", "instance", intRange(1, 100), 20, {
    label: defineMessage("Domain checks in the window"),
    group: GROUP,
  }),
  "domains.checkWindowMinutes": defineSetting("01", "instance", intRange(1, 60), 10, {
    label: defineMessage("Window for domain checks"),
    group: GROUP,
  }),
  "domains.dnsQueryTimeoutSeconds": defineSetting("01", "instance", intRange(1, 10), 2, {
    label: defineMessage("Wait for each DNS answer"),
    group: GROUP,
  }),
  "domains.dnsDeadlineSeconds": defineSetting("01", "instance", intRange(5, 60), 15, {
    label: defineMessage("Longest DNS check of a domain"),
    group: GROUP,
  }),
  "domains.dnsMaxQueries": defineSetting("01", "instance", intRange(20, 500), 150, {
    label: defineMessage("DNS queries of a domain check"),
    group: GROUP,
  }),
  "domains.dnsMaxReferrals": defineSetting("01", "instance", intRange(3, 20), 10, {
    label: defineMessage("DNS referrals followed for a name"),
    group: GROUP,
  }),
  "domains.dnsMaxDepth": defineSetting("01", "instance", intRange(1, 6), 3, {
    label: defineMessage("Nameserver names resolved one inside another"),
    group: GROUP,
  }),
} as const;
