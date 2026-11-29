import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

export const NOTICES = {
  "vendor.plan_usage": notice("05", {
    group: "licensing",
    description: defineMessage("Your active licenses are close to or over the limit of your plan"),
    severity: ["warning", "critical"],
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({
      percent: z.number().int().min(1),
      activeLicenses: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative(),
      graceEndsAt: z.iso.datetime().nullable(),
    }),
    render: ({ data, locale }, _) => ({
      title: _(defineMessage("Your plan is at {percent}% of its active licenses"), { percent: data.percent }),
      text:
        data.graceEndsAt === null
          ? _(
              defineMessage(
                "You have {activeLicenses} of {limit} active licenses. Move to a larger plan before you reach the limit.",
              ),
              { activeLicenses: data.activeLicenses, limit: data.limit },
            )
          : _(
              defineMessage(
                "You have {activeLicenses} of {limit} active licenses. From {date} you cannot create new live licenses until you move to a larger plan. Everything that exists keeps working.",
              ),
              {
                activeLicenses: data.activeLicenses,
                limit: data.limit,
                date: formatNoticeDate(data.graceEndsAt, locale),
              },
            ),
      path: null,
      fields: [
        { label: _(defineMessage("Active licenses")), value: String(data.activeLicenses) },
        { label: _(defineMessage("Plan limit")), value: String(data.limit) },
      ],
    }),
  }),
  "vendor.plan_edited": notice("05", {
    group: "licensing",
    description: defineMessage("The operator of the instance lowered something in your plan"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({ planName: z.string().max(100), effectiveFrom: z.iso.datetime() }),
    render: ({ data, locale }, _) => ({
      title: _(defineMessage("Your plan changes on {date}"), { date: formatNoticeDate(data.effectiveFrom, locale) }),
      text: _(
        defineMessage(
          "The operator of the instance changed the {plan} plan. The new terms apply from the first billing period of your vendor that starts on {date} or later. Nothing that exists is turned off; check the plan in Billing.",
        ),
        { plan: data.planName, date: formatNoticeDate(data.effectiveFrom, locale) },
      ),
      path: "/billing",
      fields: [{ label: _(defineMessage("Plan")), value: data.planName }],
    }),
  }),
} as const;
