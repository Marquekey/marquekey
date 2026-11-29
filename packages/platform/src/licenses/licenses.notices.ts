import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

export const NOTICES = {
  "license.limit_clamped": notice("03", {
    group: "licensing",
    description: defineMessage("A license asked for more than the limits this server signs"),
    severity: "warning",
    audience: { kind: "permission", permission: "licenses:manage" },
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema: z.object({
      licenseId: z.string(),
      limits: z.array(z.object({ limit: z.string(), requested: z.number().nullable(), signed: z.number() })).min(1),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The license of {customer} was signed with lower limits"), { customer: subject.name }),
      text: _(
        defineMessage(
          "The terms ask for more than the ceiling this server signs, so the document carries the ceiling. Check the limits of the plan or the product.",
        ),
      ),
      path: null,
      fields: data.limits.map((item) => ({
        label: item.limit,
        value: `${item.requested ?? "-"} -> ${item.signed}`,
      })),
    }),
  }),
  "license.document_rejected": notice("01", {
    group: "licensing",
    description: defineMessage("The terms of a license do not fit a signed document"),
    severity: "critical",
    audience: { kind: "permission", permission: "licenses:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ licenseId: z.string(), cause: z.string() }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The document of the license of {customer} cannot be signed"), {
        customer: subject.name,
      }),
      text: _(
        defineMessage(
          "The features, limits or metadata of license {license} do not fit a signed document, so its instances keep their current document until it expires. Reduce them in the plan or the license.",
        ),
        { license: data.licenseId },
      ),
      path: null,
      fields: [{ label: _(defineMessage("Cause")), value: data.cause }],
    }),
  }),
  "license.expiring": notice("01", {
    group: "licensing",
    description: defineMessage("The contract of a license is about to end"),
    severity: "warning",
    audience: { kind: "permission", permission: "licenses:manage" },
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema: z.object({
      licenseId: z.string(),
      productName: z.string(),
      planName: z.string(),
      daysLeft: z.number().int().nonnegative(),
      endsAt: z.string(),
    }),
    render: ({ data, subject, locale }, _) => {
      const date = formatNoticeDate(data.endsAt, locale);
      return {
        title: _(defineMessage("The license of {customer} ends in {days, plural, one {# day} other {# days}}"), {
          customer: subject.name,
          days: data.daysLeft,
        }),
        text: _(
          defineMessage(
            "The contract of license {license} for {product} ends on {date}. Renew it before then so the instances keep their features.",
          ),
          { license: data.licenseId, product: data.productName, date },
        ),
        path: null,
        fields: [
          { label: _(defineMessage("Product")), value: data.productName },
          { label: _(defineMessage("Plan")), value: data.planName },
          { label: _(defineMessage("Ends")), value: date },
        ],
      };
    },
  }),
} as const;
