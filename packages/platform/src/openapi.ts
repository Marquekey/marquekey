import { defineMessage } from "@marquekey/i18n";
import type { z } from "zod";

export function problemResponsesOf<T extends z.ZodType>(schema: T) {
  const content = { "application/problem+json": { schema } };
  return {
    400: { description: defineMessage("Invalid request").message, content },
    401: { description: "Unauthenticated", content },
    403: { description: "Forbidden", content },
    404: { description: defineMessage("Not found").message, content },
    409: { description: "Conflict", content },
    422: { description: "Unprocessable", content },
  } as const;
}

export const json = <T extends z.ZodType>(schema: T, description = "OK") => ({
  description,
  content: { "application/json": { schema } },
});
