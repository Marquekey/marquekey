import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "siem.destination_failing": notice("07", {
    group: "integrations",
    description: defineMessage("A SIEM destination stopped receiving events"),
    severity: "warning",
    audience: { kind: "permission", permission: "siem:manage" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      destinationId: z.string(),
      provider: z.string(),
      reason: z.string(),
      attempts: z.number().int().positive(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The SIEM destination {name} stopped receiving events"), { name: subject.name }),
      text: _(
        defineMessage(
          "{attempts, plural, one {# attempt} other {# attempts}} failed ({reason}). Marquekey keeps retrying and resumes from the same event when the destination answers.",
        ),
        { attempts: data.attempts, reason: data.reason },
      ),
      path: "/organization/siem",
      fields: [{ label: _(defineMessage("Provider")), value: data.provider }],
    }),
  }),
} as const;
