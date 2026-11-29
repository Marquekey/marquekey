import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "payment.failed": notice("03", {
    group: "licensing",
    description: defineMessage("A subscription payment failed"),
    severity: "warning",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    isDaily: true,
    dataSchema: z.object({
      subscriptionId: z.string(),
      stripeSubscriptionId: z.string(),
      licenseId: z.string().nullable(),
      message: z.string(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The payment of {customer} failed"), { customer: subject.name }),
      text: _(
        defineMessage(
          "Stripe could not charge the subscription: {message} Stripe retries it by its own rules; the license keeps its dates until the subscription ends.",
        ),
        { message: data.message },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Subscription")), value: data.stripeSubscriptionId },
        { label: _(defineMessage("License")), value: data.licenseId ?? "" },
      ],
    }),
  }),
  "subscription.sync_failed": notice("03", {
    group: "licensing",
    description: defineMessage("A Stripe subscription could not be synchronized"),
    severity: "critical",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      subscriptionId: z.string(),
      stripeSubscriptionId: z.string(),
      licenseId: z.string().nullable(),
      hours: z.number().int().positive(),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Stripe subscription {subscription} could not be synchronized"), {
        subscription: data.stripeSubscriptionId,
      }),
      text: _(
        defineMessage(
          "For {hours, plural, one {# hour} other {# hours}} the subscription could not be read or applied, so its payments may not reach the license. The daily sweep tries again; check the Stripe connection.",
        ),
        { hours: data.hours },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Subscription")), value: data.stripeSubscriptionId },
        { label: _(defineMessage("License")), value: data.licenseId ?? "" },
      ],
    }),
  }),
  "subscription.cancel_failed": notice("03", {
    group: "licensing",
    description: defineMessage("A Stripe subscription could not be canceled"),
    severity: "critical",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      stripeSubscriptionId: z.string(),
      licenseId: z.string().nullable(),
      orderId: z.string().nullable(),
      hours: z.number().int().nonnegative(),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Stripe subscription {subscription} could not be canceled"), {
        subscription: data.stripeSubscriptionId,
      }),
      text: _(
        defineMessage(
          "Stripe did not accept canceling the subscription, so it may keep charging the customer. Cancel it by hand in the Stripe dashboard.",
        ),
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Subscription")), value: data.stripeSubscriptionId },
        { label: _(defineMessage("License")), value: data.licenseId ?? "" },
        { label: _(defineMessage("Order")), value: data.orderId ?? "" },
      ],
    }),
  }),
  "payment.refunded": notice("03", {
    group: "licensing",
    description: defineMessage("A store payment was refunded"),
    severity: "warning",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      chargeId: z.string(),
      licenseId: z.string().nullable(),
      amount: z.number().int(),
      amountRefunded: z.number().int(),
      outcome: z.enum(["recorded", "suspended", "order_refunded", "reverted", "support_ended"]),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Charge {charge} was refunded"), { charge: data.chargeId }),
      text: {
        recorded: _(defineMessage("The refund was recorded; the license did not change.")),
        order_refunded: _(defineMessage("The refund was recorded; the license did not change.")),
        suspended: _(defineMessage("The full amount was refunded and the perpetual license was suspended.")),
        reverted: _(defineMessage("The extension was refunded and the license went back to its previous terms.")),
        support_ended: _(
          defineMessage(
            "The support was refunded: the license went back to the base support level and will not renew it.",
          ),
        ),
      }[data.outcome],
      path: null,
      fields: [
        { label: _(defineMessage("License")), value: data.licenseId ?? "" },
        { label: _(defineMessage("Refunded")), value: `${data.amountRefunded} / ${data.amount}` },
      ],
    }),
  }),
  "payment.disputed": notice("03", {
    group: "licensing",
    description: defineMessage("A store payment is disputed"),
    severity: "critical",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      chargeId: z.string(),
      licenseId: z.string().nullable(),
      reason: z.string().nullable(),
      isSuspended: z.boolean(),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Charge {charge} is disputed"), { charge: data.chargeId }),
      text: data.isSuspended
        ? _(
            defineMessage(
              "The license was suspended and its subscription will not renew. Answer the dispute in Stripe; resuming the license is manual.",
            ),
          )
        : _(defineMessage("Answer the dispute in Stripe.")),
      path: null,
      fields: [
        { label: _(defineMessage("License")), value: data.licenseId ?? "" },
        { label: _(defineMessage("Reason")), value: data.reason ?? "" },
      ],
    }),
  }),
} as const;
