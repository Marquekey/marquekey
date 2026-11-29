import { z } from "zod";
import { docUrlSchema, errorCodeSchema } from "./error-entry.ts";

export const problemSchema = z.looseObject({
  code: errorCodeSchema,
  message: z.string().min(1),
  docUrl: docUrlSchema,
  nextStep: z.string().min(1),
});
export type Problem = z.infer<typeof problemSchema>;
