import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

export const NOTICES = {
  "vendor.standing": notice("05", {
    group: "licensing",
    description: defineMessage("A payment of your plan failed, or the vendor is read-only, restricted or suspended"),
    severity: ["warning", "critical"],
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({
      state: z.enum(["past_due", "read_only", "restricted", "suspended"]),
      readOnlyAt: z.iso.datetime().nullable(),
      cancelAt: z.iso.datetime().nullable(),
    }),
    render: ({ data, locale }, _) => {
      const fields =
        data.cancelAt === null
          ? []
          : [{ label: _(defineMessage("Back to Dev on")), value: formatNoticeDate(data.cancelAt, locale) }];
      if (data.state === "past_due") {
        return {
          title: _(defineMessage("The payment of your plan failed")),
          text: _(
            defineMessage(
              "Update the payment method in Billing. Everything keeps working; from {date} the configuration becomes read-only until the invoice is paid.",
            ),
            { date: data.readOnlyAt === null ? "" : formatNoticeDate(data.readOnlyAt, locale) },
          ),
          path: "/billing",
          fields,
        };
      }
      if (data.state === "read_only") {
        return {
          title: _(defineMessage("Your configuration is read-only")),
          text: _(
            defineMessage(
              "An invoice of your plan is unpaid. Products, plans, brand, domains, webhooks, API keys and users cannot change until you update the payment method in Billing. Licenses, sales, renewals and instances keep working.",
            ),
          ),
          path: "/billing",
          fields,
        };
      }
      if (data.state === "restricted") {
        return {
          title: _(defineMessage("Your vendor is restricted")),
          text: _(
            defineMessage(
              "The subscription was canceled for an unpaid invoice and your active licenses are over the limit of Dev. New live licenses and new sales are stopped until you choose a plan in Billing. Everything that exists keeps working.",
            ),
          ),
          path: "/billing",
          fields: [],
        };
      }
      return {
        title: _(defineMessage("Your vendor is suspended")),
        text: _(
          defineMessage(
            "The operator of the instance suspended this vendor. Only the owner can read its data; contact the operator.",
          ),
        ),
        path: null,
        fields: [],
      };
    },
  }),
  "support_access.requested": notice("05", {
    group: "licensing",
    description: defineMessage("The operator of the instance asks to read your data to give you support"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({
      grantId: z.string(),
      reason: z.string().max(500),
      durationHours: z.number().int().positive(),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("The operator asks for support access")),
      text: _(
        defineMessage(
          "The operator of the instance asks to read your products, plans, licenses, activations, events and webhook deliveries for {hours} hours. Nothing is readable until an owner approves it. Reason: {reason}",
        ),
        { hours: data.durationHours, reason: data.reason },
      ),
      path: "/organization/support-access",
      fields: [{ label: _(defineMessage("Duration (hours)")), value: String(data.durationHours) }],
    }),
  }),
  "vendor.operator_action": notice("05", {
    group: "licensing",
    description: defineMessage("The operator of the instance changed something on your vendor"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({ action: z.enum(["plan_assigned", "second_factor_reset", "key_rotation"]) }),
    render: ({ data }, _) => {
      if (data.action === "plan_assigned") {
        return {
          title: _(defineMessage("The operator changed your plan")),
          text: _(defineMessage("The operator of the instance assigned a plan to your vendor. Check it in Billing.")),
          path: "/billing",
          fields: [],
        };
      }
      if (data.action === "second_factor_reset") {
        return {
          title: _(defineMessage("The operator reset the second factor of a user")),
          text: _(
            defineMessage(
              "On request, the operator of the instance removed the second factor of a member of your vendor. That user sets it up again on the next sign-in.",
            ),
          ),
          path: null,
          fields: [],
        };
      }
      return {
        title: _(defineMessage("The operator rotated your data key")),
        text: _(defineMessage("The operator of the instance started the rotation of the data key of your vendor.")),
        path: null,
        fields: [],
      };
    },
  }),
} as const;
