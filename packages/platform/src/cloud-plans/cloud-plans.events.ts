import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "05",
  {
    webhook: ["vendor.over_limit", "vendor.plan_changed"],
    internal: ["billing.plan_created", "billing.plan_version_created", "billing.plan_archived"],
  },
  {
    "vendor.over_limit": z.looseObject({
      activeLicenses: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative(),
      graceEndsAt: z.iso.datetime(),
    }),
    "vendor.plan_changed": z.looseObject({
      fromPlanId: z.string().nullable(),
      toPlanId: z.string(),
      reason: z.enum(["checkout", "upgrade", "downgrade", "dunning", "operator", "plan_edited"]),
    }),
    "billing.plan_created": z.strictObject({
      planId: z.string(),
      planKey: z.string().max(40),
      copiedFromPlanId: z.string(),
    }),
    "billing.plan_version_created": z.strictObject({
      planId: z.string(),
      versionId: z.string(),
      applies: z.enum(["immediate", "next_period"]),
      effectiveFrom: z.iso.datetime(),
    }),
    "billing.plan_archived": z.strictObject({ planId: z.string(), planKey: z.string().max(40) }),
  },
);
