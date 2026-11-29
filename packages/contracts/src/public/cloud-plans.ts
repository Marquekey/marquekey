import { z } from "zod";
import { amountSchema, currencySchema, featureKeySchema, limitValueSchema, timestampSchema } from "../primitives.ts";
import { displayNameSchema, publicSlugSchema } from "./common.ts";

export const CLOUD_PLANS_V1 = "cloudPlans.v1";

export const cloudPlansV1Schema = z.object({
  measuredAt: timestampSchema,
  data: z.array(
    z.object({
      planKey: publicSlugSchema,
      name: displayNameSchema,
      isSelfService: z.boolean(),
      supportLevel: z.enum(["community", "email_72h", "email_24h", "contract"]),
      sla: z.enum(["none", "99_9", "contract"]),
      limits: z.object({
        activeLicenses: limitValueSchema,
        products: limitValueSchema,
        users: limitValueSchema,
        domains: limitValueSchema,
      }),
      capabilities: z.array(featureKeySchema),
      poweredBy: z.boolean(),
      customDomains: z.boolean(),
      prices: z.array(
        z.object({ interval: z.enum(["month", "year"]), currency: currencySchema, amount: amountSchema }),
      ),
    }),
  ),
});
export type CloudPlansV1 = z.infer<typeof cloudPlansV1Schema>;
