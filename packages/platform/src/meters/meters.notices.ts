import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "usage.disputed": notice("06", {
    group: "licensing",
    description: defineMessage("A customer disputed the usage of a period"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner", "admin", "sales"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      licenseId: z.string(),
      periodId: z.string(),
      meterKey: z.string(),
      message: z.string(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{customer} disputed the usage of {meter}"), {
        customer: subject.name,
        meter: data.meterKey,
      }),
      text: _(defineMessage("The customer wrote: {message}"), { message: data.message }),
      path: `/licenses/${data.licenseId}`,
      fields: [{ label: _(defineMessage("Period")), value: data.periodId }],
    }),
  }),
  "usage.threshold_reached": notice("06", {
    group: "licensing",
    description: defineMessage("A license passed the threshold of a usage alert rule"),
    severity: "info",
    audience: { kind: "roles", roles: ["owner", "admin"] },
    reseller: true,
    defaults: { inApp: true, email: false },
    dataSchema: z.object({
      licenseId: z.string(),
      ruleId: z.string(),
      target: z.enum(["meter", "limit"]),
      key: z.string(),
      thresholdPercent: z.number().int().min(1).max(200),
      percent: z.number().int().nonnegative(),
      used: z.number().nonnegative(),
      allowed: z.number().nonnegative(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{customer} reached {percent}% of {key}"), {
        customer: subject.name,
        percent: data.percent,
        key: data.key,
      }),
      text: _(
        defineMessage(
          "The license {license} uses {used} of {allowed} for {key}. The rule alerts at {threshold}%. Nothing is turned off.",
        ),
        {
          license: data.licenseId,
          used: data.used,
          allowed: data.allowed,
          key: data.key,
          threshold: data.thresholdPercent,
        },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("In use")), value: String(data.used) },
        { label: _(defineMessage("Allowed")), value: String(data.allowed) },
      ],
    }),
  }),
  "usage.invoice_failed": notice("06", {
    group: "licensing",
    description: defineMessage("The usage of a period could not be billed in Stripe"),
    severity: "critical",
    audience: { kind: "roles", roles: ["owner"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      licenseId: z.string(),
      periodId: z.string(),
      meterKey: z.string(),
      reason: z.enum(["stripe_connection", "stripe_error"]),
      message: z.string(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The usage of {customer} for {meter} was not billed"), {
        customer: subject.name,
        meter: data.meterKey,
      }),
      text:
        data.reason === "stripe_connection"
          ? _(
              defineMessage(
                "Stripe rejected the connection: {message} Reconnect Stripe for this mode and retry the period.",
              ),
              { message: data.message },
            )
          : _(defineMessage("Stripe kept failing until the retry window ended: {message} Retry the period."), {
              message: data.message,
            }),
      path: `/licenses/${data.licenseId}`,
      fields: [{ label: _(defineMessage("Period")), value: data.periodId }],
    }),
  }),
  "usage.invoice_unpaid": notice("06", {
    group: "licensing",
    description: defineMessage("A usage invoice was not paid, was refunded or was disputed"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner", "admin", "sales"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      licenseId: z.string(),
      periodId: z.string(),
      invoiceId: z.string(),
      problem: z.enum(["payment_failed", "refunded", "disputed"]),
    }),
    render: ({ data, subject }, _) => ({
      title:
        data.problem === "payment_failed"
          ? _(defineMessage("The usage invoice of {customer} was not paid"), { customer: subject.name })
          : _(defineMessage("The usage invoice of {customer} was refunded or disputed"), { customer: subject.name }),
      text: _(
        defineMessage(
          "The license and its subscription keep working: usage is billed apart and never turns anything off. Follow up in Stripe.",
        ),
      ),
      path: `/licenses/${data.licenseId}`,
      fields: [
        { label: _(defineMessage("Period")), value: data.periodId },
        { label: _(defineMessage("Invoice")), value: data.invoiceId },
      ],
    }),
  }),
} as const;
