import { z } from "@hono/zod-openapi";
import { CLOUD_PLAN_KEY_PATTERN } from "@marquekey/db/cloud-plans";
import { SETTINGS } from "@marquekey/platform/settings";

const count = (max: number) => z.number().int().min(0).max(max);

export const PLAN_QUOTA_KEYS = (Object.keys(SETTINGS) as (keyof typeof SETTINGS)[])
  .filter((key) => SETTINGS[key].planControlled && SETTINGS[key].scope !== "instance")
  .sort();

const PlanQuotas = z
  .strictObject(Object.fromEntries(PLAN_QUOTA_KEYS.map((key) => [key, SETTINGS[key].schema as z.ZodNumber])))
  .openapi("CloudPlanQuotas");

export const PlanVersionInput = z
  .strictObject({
    maxActiveLicenses: count(10_000_000),
    maxProducts: count(100_000),
    maxUsers: count(100_000),
    maxDomains: count(100_000),
    capabilities: z.array(z.string().min(1).max(64)).max(64),
    limits: z.record(z.string().min(1).max(64), count(10_000_000)),
    quotas: PlanQuotas,
    poweredBy: z.boolean(),
    customDomains: z.boolean(),
  })
  .openapi("CloudPlanVersionInput", {
    example: {
      maxActiveLicenses: 500,
      maxProducts: 10,
      maxUsers: 5,
      maxDomains: 2,
      capabilities: ["usage.metering", "data.portability"],
      limits: {},
      quotas: {
        "quotas.emailsPerMonth": 10_000,
        "quotas.apiRequestsPerMinute": 600,
        "quotas.webhookDeliveriesPerMinute": 300,
        "quotas.instanceRequestsPerMinutePerProduct": 3_000,
        "quotas.importRowsPerJob": 100_000,
        "events.retentionDays": 365,
      },
      poweredBy: false,
      customDomains: true,
    },
  });

export type PlanVersionInput = z.infer<typeof PlanVersionInput>;

export const CustomPlanInput = z
  .strictObject({
    copyFromPlanId: z.string().min(1).max(64),
    planKey: z.string().regex(new RegExp(CLOUD_PLAN_KEY_PATTERN)),
    name: z.string().trim().min(1).max(100),
  })
  .openapi("CloudCustomPlanInput", {
    example: { copyFromPlanId: "cpl_01JB7P9K2AQ3XWZ4Y5V6T7S8R1", planKey: "enterprise-example", name: "Example Inc" },
  });
