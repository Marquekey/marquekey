import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const BACKUP_FAILURE_CODES = [
  "destination_unreachable",
  "authentication_failed",
  "storage_full",
  "encryption_failed",
  "timeout",
  "unknown",
] as const;

export const NOTICES = {
  "backup.failed": notice("01", {
    group: "instance",
    description: defineMessage("A backup of the instance failed"),
    severity: "critical",
    audience: { kind: "operator" },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({ destination: z.string().max(100), reason: z.enum(BACKUP_FAILURE_CODES) }),
    render: ({ data }, _) => ({
      title: _(defineMessage("The backup to {destination} failed"), { destination: data.destination }),
      text: _(
        defineMessage(
          "{reason, select, destination_unreachable {The destination could not be reached} authentication_failed {The destination rejected the credentials} storage_full {The destination has no space left} encryption_failed {The backup could not be encrypted} timeout {The backup took too long} other {The backup failed for an unknown reason}}. Without a recent backup you cannot recover the instance.",
        ),
        { reason: data.reason },
      ),
      path: "/organization/backups",
      fields: [{ label: _(defineMessage("Destination")), value: data.destination }],
    }),
  }),
} as const;
