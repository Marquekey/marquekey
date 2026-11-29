import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

export const NOTICES = {
  "host.verification_lost": notice("01", {
    group: "licensing",
    description: defineMessage("A host of a product lost its verification"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      hostId: z.string(),
      host: z.string(),
      aliasUntil: z.string().nullable(),
    }),
    render: ({ data, subject, locale }, _) => ({
      title: _(defineMessage("The host {host} lost its verification"), { host: data.host }),
      text: data.aliasUntil
        ? _(
            defineMessage(
              "The TXT record of {host} is gone. It keeps answering instances until {date}, but new documents use another address. Add the record again and verify the host.",
            ),
            { host: data.host, date: formatNoticeDate(data.aliasUntil, locale) },
          )
        : _(
            defineMessage(
              "The TXT record of {host} is gone. New documents use another address. Add the record again and verify the host.",
            ),
            { host: data.host },
          ),
      path: null,
      fields: [
        { label: _(defineMessage("Host")), value: data.host },
        { label: _(defineMessage("Product")), value: subject.name },
      ],
    }),
  }),
} as const;
