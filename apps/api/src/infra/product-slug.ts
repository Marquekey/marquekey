import { z } from "@hono/zod-openapi";
import { defineMessage } from "@marquekey/i18n";

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "test",
  "pay",
  "a",
  "s",
  "p",
  "store",
  "portal",
  "licenses",
  "invoices",
  "sign-in",
  "complete-account",
]);

export const SLUG = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(40)
  .refine((slug) => !RESERVED_SLUGS.has(slug), {
    message: defineMessage("this slug is reserved for the store and portal addresses").id,
  });
