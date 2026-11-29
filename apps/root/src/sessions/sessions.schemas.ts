import { z } from "@hono/zod-openapi";

export const Credentials = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254)),
  password: z.string().min(12).max(128),
});

export const CurrentUser = z.object({ email: z.string() });
