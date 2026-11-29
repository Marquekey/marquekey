import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice, type Translate } from "../entries.ts";

interface MismatchData {
  reason: string;
  isRetryable: boolean;
  isSubscriptionCanceled?: boolean | undefined;
}

export const REFUNDED_MISMATCHES = ["duplicate_payment", "link_canceled"] as const;
const REFUNDED_REASONS = new Set<string>(REFUNDED_MISMATCHES);

function textOf(data: MismatchData, _: Translate): string {
  if (REFUNDED_REASONS.has(data.reason)) {
    return _(
      defineMessage(
        "It was paid after its payment link was already paid or canceled ({reason}). No license was issued: the payment is refunded and any subscription it started is canceled on their own.",
      ),
      { reason: data.reason },
    );
  }
  if (data.isRetryable) {
    return _(
      defineMessage(
        "It was paid but the license could not be issued ({reason}). Fix the cause and use Retry in Orders, or refund it in Stripe.",
      ),
      { reason: data.reason },
    );
  }
  if (data.isSubscriptionCanceled) {
    return _(
      defineMessage(
        "It was paid but does not match what Stripe charged ({reason}). Its Stripe subscription is being canceled so it does not charge again; refund the payment in Stripe or issue a license by hand.",
      ),
      { reason: data.reason },
    );
  }
  return _(
    defineMessage(
      "It was paid but does not match what Stripe charged ({reason}). Review it in Stripe: refund it or issue a license by hand.",
    ),
    { reason: data.reason },
  );
}

export const NOTICES = {
  "order.mismatch": notice("03", {
    group: "licensing",
    description: defineMessage("A paid order could not be completed"),
    severity: "critical",
    audience: { kind: "permission", permission: "store:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      orderId: z.string(),
      reason: z.string(),
      isRetryable: z.boolean(),
      amount: z.number().int(),
      currency: z.string(),
      isSubscriptionCanceled: z.boolean().optional(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("Order {order} of {customer} needs attention"), {
        order: data.orderId,
        customer: subject.name,
      }),
      text: textOf(data, _),
      path: null,
      fields: [
        { label: _(defineMessage("Order")), value: data.orderId },
        { label: _(defineMessage("Reason")), value: data.reason },
      ],
    }),
  }),
} as const;
