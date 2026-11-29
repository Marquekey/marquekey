import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "emission_report.missing": notice("07", {
    group: "licensing",
    description: defineMessage("A reseller did not send its emission report on time"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ resellerId: z.string(), period: z.string() }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{reseller} has no emission report for {period}"), {
        reseller: subject.name,
        period: data.period,
      }),
      text: _(
        defineMessage(
          "The report of {period} was due today. Upload it, bring it from the server of the reseller or ask the reseller for it.",
        ),
        { period: data.period },
      ),
      path: "/sales/resellers",
      fields: [],
    }),
  }),
} as const;
