import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "break_glass.opened": notice("01", {
    group: "licensing",
    description: defineMessage("The operator of the instance opened break-glass access to your data"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({
      grantId: z.string(),
      level: z.enum(["read", "admin"]),
      reason: z.string().max(500),
      minutes: z.number().int().positive(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The operator opened break-glass access")),
      text: _(
        defineMessage(
          "The operator of the instance ({email}) opened {level, select, read {read-only} other {admin}} break-glass access to your vendor for {minutes} minutes. Reason: {reason}",
        ),
        { email: subject.name, level: data.level, minutes: data.minutes, reason: data.reason },
      ),
      path: "/organization/audit",
      fields: [
        { label: _(defineMessage("Operator")), value: subject.name },
        { label: _(defineMessage("Duration (minutes)")), value: String(data.minutes) },
      ],
    }),
  }),
} as const;
