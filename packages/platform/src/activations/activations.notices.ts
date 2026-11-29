import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "activation.takeover": notice("01", {
    group: "licensing",
    description: defineMessage("Another instance took over an activation"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner", "admin"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      licenseId: z.string(),
      activationId: z.string(),
      hostname: z.string().nullable(),
      takeovers: z.number().int().positive(),
      windowHours: z.number().int().positive(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("An instance took over a license of {customer}"), { customer: subject.name }),
      text: _(
        defineMessage(
          "{hasHost, select, true {A new instance ({host}) took over activation {activation}.} other {A new instance took over activation {activation}.}} It happened {count, plural, one {# time} other {# times}} in the last {hours, plural, one {# hour} other {# hours}}.",
        ),
        {
          hasHost: data.hostname ? "true" : "false",
          host: data.hostname ?? "",
          activation: data.activationId,
          count: data.takeovers,
          hours: data.windowHours,
        },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("License")), value: data.licenseId },
        { label: _(defineMessage("Activation")), value: data.activationId },
      ],
    }),
  }),
} as const;
