import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

const REASONS = {
  key_rejected: defineMessage("Stripe rejected the key"),
  missing_permissions: defineMessage("The key lost permissions the store needs"),
  deauthorized: defineMessage("The account removed the access of this server"),
};

export const NOTICES = {
  "stripe.connection_lost": notice("03", {
    group: "integrations",
    description: defineMessage("A Stripe connection stopped working"),
    severity: "critical",
    audience: { kind: "permission", permission: "stripe:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      connectionId: z.string(),
      accountId: z.string(),
      reason: z.enum(["key_rejected", "missing_permissions", "deauthorized"]),
      subscriptions: z.number().int().nonnegative(),
      firstUnsyncedEnd: z.string().nullable(),
    }),
    render: ({ data, locale }, _) => ({
      title: _(defineMessage("Stripe account {account} is no longer connected"), { account: data.accountId }),
      text: data.firstUnsyncedEnd
        ? _(
            defineMessage(
              "Checkout and payment links are off. Stripe keeps charging {count, plural, one {# subscription} other {# subscriptions}}, but their licenses stop renewing from {date}. Reconnect the same account to sync them again.",
            ),
            { count: data.subscriptions, date: formatNoticeDate(data.firstUnsyncedEnd, locale) },
          )
        : _(defineMessage("Checkout and payment links are off. Reconnect the same account to sell with Stripe again.")),
      path: null,
      fields: [
        { label: _(defineMessage("Account")), value: data.accountId },
        { label: _(defineMessage("Reason")), value: _(REASONS[data.reason]) },
      ],
    }),
  }),
} as const;
