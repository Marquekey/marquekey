import { z } from "@hono/zod-openapi";
import { USAGE_BILLING_PATHS, USAGE_PERIOD_STATUSES } from "@marquekey/db/usage";

export const UsagePeriod = z
  .object({
    id: z.string(),
    licenseId: z.string(),
    meterId: z.string(),
    meterKey: z.string(),
    meterLabels: z.record(z.string(), z.string()),
    meterUnitLabels: z.record(z.string(), z.string()),
    subscriptionId: z.string().nullable(),
    startsAt: z.string(),
    endsAt: z.string(),
    status: z.enum(USAGE_PERIOD_STATUSES),
    billingPath: z.enum(USAGE_BILLING_PATHS).nullable(),
    daily: z.record(z.string(), z.number()),
    observedMax: z.number(),
    estimated: z.boolean(),
    included: z.number(),
    prepaidQuantity: z.number(),
    overageUnits: z.number(),
    unitPrice: z.number().int().nullable(),
    charge: z.number().int().nullable(),
    currency: z.string(),
    overrideValue: z.number().nullable(),
    overrideReason: z.string().nullable(),
    disputedAt: z.string().nullable(),
    disputeMessage: z.string().nullable(),
    disputeResolvedAt: z.string().nullable(),
    disputeResolution: z.string().nullable(),
    holdOnDispute: z.boolean(),
    anomalies: z.array(
      z.object({ kind: z.string(), at: z.string(), detail: z.record(z.string(), z.unknown()).optional() }),
    ),
    invoices: z.array(
      z.object({
        kind: z.string(),
        stripeInvoiceId: z.string(),
        stripeAccountId: z.string(),
        amount: z.number().int(),
        units: z.number(),
      }),
    ),
    lateReports: z.number().int(),
    closedAt: z.string().nullable(),
  })
  .openapi("UsagePeriod");
