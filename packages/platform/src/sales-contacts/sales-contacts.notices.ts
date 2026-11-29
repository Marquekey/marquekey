import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "sales.contact_received": notice("03", {
    group: "licensing",
    description: defineMessage("Someone asked to talk to sales"),
    severity: "info",
    audience: { kind: "roles", roles: ["owner", "admin", "sales"] },
    defaults: { inApp: true, email: false },
    dataSchema: z.object({
      salesContactId: z.string(),
      productName: z.string(),
      email: z.string(),
      company: z.string().nullable(),
      planHint: z.string().nullable(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{name} wants to talk about {product}"), {
        name: subject.name,
        product: data.productName,
      }),
      text: _(defineMessage("Reply to {email}. The message is saved with the request."), { email: data.email }),
      path: "/sales/contacts",
      fields: [
        { label: _(defineMessage("Email")), value: data.email },
        ...(data.company === null ? [] : [{ label: _(defineMessage("Company")), value: data.company }]),
        ...(data.planHint === null ? [] : [{ label: _(defineMessage("Plan")), value: data.planHint }]),
      ],
    }),
  }),
} as const;
