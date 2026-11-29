import type { z } from "zod";

export function rangeOf(setting: { schema: z.ZodNumber }) {
  return { min: setting.schema.minValue ?? undefined, max: setting.schema.maxValue ?? undefined };
}
