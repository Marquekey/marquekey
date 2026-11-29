import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

const AUDIENCE = { kind: "roles", roles: ["owner", "admin", "sales"] } as const;

const dataSchema = z.object({
  trialId: z.string(),
  licenseId: z.string(),
  productName: z.string(),
  endsAt: z.string(),
});

export const NOTICES = {
  "trial.converted": notice("03", {
    group: "licensing",
    description: defineMessage("A trial became a paid license"),
    severity: "info",
    audience: AUDIENCE,
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema: dataSchema.extend({ to: z.enum(["store", "sales"]) }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{customer} converted the trial of {product}"), {
        customer: subject.name,
        product: data.productName,
      }),
      text: _(
        data.to === "store"
          ? defineMessage("They bought a license in the store. The key and the activation stay the same.")
          : defineMessage("The trial became a sales license. The key and the activation stay the same."),
      ),
      path: null,
      fields: [{ label: _(defineMessage("License")), value: data.licenseId }],
    }),
  }),
  "trial.ending": notice("03", {
    group: "licensing",
    description: defineMessage("A trial is about to end"),
    severity: "info",
    audience: AUDIENCE,
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema: dataSchema.extend({ daysLeft: z.number().int().nonnegative() }),
    render: ({ data, subject, locale }, _) => ({
      title: _(defineMessage("The trial of {customer} for {product} is about to end"), {
        customer: subject.name,
        product: data.productName,
      }),
      text: _(defineMessage("It ends on {date}. This is a good moment to reach out."), {
        date: formatNoticeDate(data.endsAt, locale),
      }),
      path: null,
      fields: [{ label: _(defineMessage("License")), value: data.licenseId }],
    }),
  }),
  "trial.expired": notice("03", {
    group: "licensing",
    description: defineMessage("A trial ended without converting"),
    severity: "info",
    audience: AUDIENCE,
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema,
    render: ({ data, subject, locale }, _) => ({
      title: _(defineMessage("The trial of {customer} for {product} ended"), {
        customer: subject.name,
        product: data.productName,
      }),
      text: _(defineMessage("It ended on {date}. They can still buy or ask for an extension."), {
        date: formatNoticeDate(data.endsAt, locale),
      }),
      path: null,
      fields: [{ label: _(defineMessage("License")), value: data.licenseId }],
    }),
  }),
} as const;
