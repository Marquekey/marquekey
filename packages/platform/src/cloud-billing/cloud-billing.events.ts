import { z } from "zod";
import { defineEvents } from "../entries.ts";

const stripeId = z.string().max(255);
const nullableId = stripeId.nullable();

export const EVENTS = defineEvents(
  "05",
  {
    webhook: [],
    internal: [
      "billing.checkout_started",
      "billing.subscription_updated",
      "billing.subscription_ignored",
      "billing.subscription_unmatched",
      "billing.double_checkout",
      "billing.charge_refunded",
      "billing.charge_disputed",
      "billing.settings_updated",
      "billing.stripe_key_removed",
      "billing.plan_price_updated",
    ],
  },
  {
    "billing.checkout_started": z.strictObject({ planId: z.string(), interval: z.enum(["month", "year"]) }),
    "billing.subscription_updated": z.strictObject({
      subscriptionId: stripeId,
      status: z.string().max(40),
      planId: z.string().nullable(),
      cancelAtPeriodEnd: z.boolean(),
    }),
    "billing.subscription_ignored": z.strictObject({
      subscriptionId: stripeId,
      status: z.string().max(40),
      currentSubscriptionId: nullableId,
      reason: z.enum(["not_current", "custom_plan"]),
    }),
    "billing.subscription_unmatched": z.strictObject({
      subscriptionId: stripeId,
      status: z.string().max(40),
      productIds: z.array(stripeId).max(20),
    }),
    "billing.double_checkout": z.strictObject({ subscriptionId: stripeId, currentSubscriptionId: stripeId }),
    "billing.charge_refunded": z.strictObject({ chargeId: stripeId, customerId: stripeId }),
    "billing.charge_disputed": z.strictObject({ chargeId: stripeId, disputeId: stripeId, customerId: stripeId }),
    "billing.settings_updated": z.strictObject({
      stripeAccountId: stripeId,
      livemode: z.boolean(),
      currency: z.string().length(3),
      isKeyChanged: z.boolean(),
      isIdentityChanged: z.boolean(),
      hasManualWebhookSecret: z.boolean(),
    }),
    "billing.stripe_key_removed": z.strictObject({ stripeAccountId: nullableId, livemode: z.boolean().nullable() }),
    "billing.plan_price_updated": z.strictObject({
      planId: z.string(),
      interval: z.enum(["month", "year"]),
      currency: z.string().length(3),
      from: z.strictObject({ amount: z.number().int(), isActive: z.boolean() }).nullable(),
      to: z.strictObject({ amount: z.number().int(), isActive: z.boolean() }),
    }),
  },
);
