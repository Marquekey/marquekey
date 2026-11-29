import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Certificates");

export const SETTINGS = {
  "tls.acme.directoryUrl": defineSetting(
    "05",
    "instance",
    z.url({ protocol: /^https$/ }),
    "https://acme-v02.api.letsencrypt.org/directory",
    { label: defineMessage("ACME directory of the certificate authority"), group: GROUP },
  ),
  "tls.acme.fallbackDirectoryUrl": defineSetting("05", "instance", z.url({ protocol: /^https$/ }).nullable(), null, {
    label: defineMessage("ACME directory of the backup certificate authority"),
    group: GROUP,
  }),
  "tls.cloudflareZoneId": defineSetting(
    "05",
    "instance",
    z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .nullable(),
    null,
    { label: defineMessage("Cloudflare zone of the vendor host domain"), group: GROUP },
  ),
  "tls.issueBatchSize": defineSetting("05", "instance", intRange(1, 100), 10, {
    label: defineMessage("Certificates issued or renewed each minute"),
    group: GROUP,
  }),
  "tls.issue.maxAttempts": defineSetting("05", "instance", intRange(1, 20), 5, {
    label: defineMessage("Failed attempts before a certificate is marked as failed"),
    group: GROUP,
  }),
  "tls.issue.backoffBaseMinutes": defineSetting("05", "instance", intRange(1, 60), 5, {
    label: defineMessage("Minutes before the first retry of a failed certificate (doubles each time)"),
    group: GROUP,
  }),
  "tls.issue.maxBackoffHours": defineSetting("05", "instance", intRange(1, 48), 6, {
    label: defineMessage("Longest wait between retries of a failed certificate (hours)"),
    group: GROUP,
  }),
  "tls.issue.leaseMinutes": defineSetting("05", "instance", intRange(5, 120), 15, {
    label: defineMessage("Minutes a certificate stays reserved while it is being issued"),
    group: GROUP,
  }),
  "tls.issue.txtWaitSeconds": defineSetting("05", "instance", intRange(30, 900), 120, {
    label: defineMessage("Seconds to wait for the DNS challenge record to appear"),
    group: GROUP,
  }),
} as const;
