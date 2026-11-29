import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

const PURPOSES = {
  store: defineMessage("Store"),
  portal: defineMessage("Portal"),
  email: defineMessage("Email"),
};

const dataSchema = z.object({
  domainId: z.string(),
  host: z.string(),
  purpose: z.enum(["store", "portal", "email"]),
  graceUntil: z.string().nullable(),
});

export const NOTICES = {
  "domain.verification_lost": notice("03", {
    group: "integrations",
    description: defineMessage("A store or portal domain lost its TXT record"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema,
    render: ({ data, locale }, _) => ({
      title: _(defineMessage("The domain {host} lost its verification"), { host: data.host }),
      text: _(
        defineMessage(
          "The TXT record of {host} is gone. The domain keeps serving until {date}; after that your customers get the default address. Add the record again and check the domain.",
        ),
        { host: data.host, date: data.graceUntil ? formatNoticeDate(data.graceUntil, locale) : "" },
      ),
      path: "/brand/domains",
      fields: [
        { label: _(defineMessage("Domain")), value: data.host },
        { label: _(defineMessage("Purpose")), value: _(PURPOSES[data.purpose]) },
      ],
    }),
  }),
  "domain.failed": notice("03", {
    group: "integrations",
    description: defineMessage("A store or portal domain stopped serving"),
    severity: "critical",
    audience: { kind: "roles", roles: ["owner"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema,
    render: ({ data }, _) => ({
      title: _(defineMessage("The domain {host} stopped serving"), { host: data.host }),
      text: _(
        defineMessage(
          "{host} went without its TXT record for the whole grace period. Your customers get the default address until you add the record again and check the domain.",
        ),
        { host: data.host },
      ),
      path: "/brand/domains",
      fields: [
        { label: _(defineMessage("Domain")), value: data.host },
        { label: _(defineMessage("Purpose")), value: _(PURPOSES[data.purpose]) },
      ],
    }),
  }),
} as const;
