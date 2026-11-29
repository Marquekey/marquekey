import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "usage.limit_reached": notice("01", {
    group: "licensing",
    description: defineMessage("A license is using more than its limit allows"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner", "admin"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      licenseId: z.string(),
      limitKey: z.string(),
      limitName: z.string(),
      limit: z.number().int().nonnegative(),
      observed: z.number().int().nonnegative(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{customer} passed its limit of {limitName}"), {
        customer: subject.name,
        limitName: data.limitName,
      }),
      text: _(
        defineMessage(
          "The license {license} reports {observed} for {limitName} and allows {limit}. Nothing is turned off; the product decides what to do.",
        ),
        { license: data.licenseId, observed: data.observed, limitName: data.limitName, limit: data.limit },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Limit")), value: String(data.limit) },
        { label: _(defineMessage("In use")), value: String(data.observed) },
      ],
    }),
  }),
} as const;
