import { z } from "@hono/zod-openapi";
import type { Deps } from "../infra/context.ts";
import { readInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";

export const SMTP_SECRET = "smtp";

export const SMTP_SECURITY = ["tls", "starttls", "none"] as const;

export const SmtpInputSchema = z.strictObject({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/),
  port: z.number().int().min(1).max(65_535),
  security: z.enum(SMTP_SECURITY),
  username: z.string().trim().min(1).max(320).nullable(),
  password: z.string().min(1).max(1_024).optional(),
  from: z.string().trim().min(3).max(320),
});
export type SmtpInput = z.infer<typeof SmtpInputSchema>;

export const SmtpStored = SmtpInputSchema.omit({ password: true }).extend({ password: z.string().nullable() });
export type SmtpStored = z.infer<typeof SmtpStored>;

export async function readSmtp(deps: Pick<Deps, "db" | "secrets">): Promise<SmtpStored | null> {
  const text = await readInstanceSecret(deps.db, deps, SMTP_SECRET);
  return text === null ? null : SmtpStored.parse(JSON.parse(text));
}
