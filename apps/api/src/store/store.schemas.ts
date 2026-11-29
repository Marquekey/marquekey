import { z } from "@hono/zod-openapi";
import { INTERVALS } from "@marquekey/db/store-settings";
import { idSchema } from "../infra/http.ts";

const KEY = z.string().min(1).max(64);
const COUNT = z.number().int().min(1).max(2_147_483_647);

export const QuoteFields = {
  storePlanId: idSchema().optional(),
  features: z.array(KEY).min(1).max(256).optional(),
  interval: z.enum([...INTERVALS, "perpetual"]),
  instances: COUNT,
  addons: z
    .array(z.strictObject({ addonId: idSchema(), units: COUNT }))
    .max(256)
    .default([]),
  supportLevel: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .min(2)
    .max(40)
    .optional(),
  offline: z.boolean().default(false),
};
