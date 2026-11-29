import { z } from "@hono/zod-openapi";

export const LocalesSchema = z
  .object({ default: z.string(), available: z.array(z.object({ code: z.string(), name: z.string() })) })
  .openapi("Locales");
