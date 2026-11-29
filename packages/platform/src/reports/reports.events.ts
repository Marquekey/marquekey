import { modeSchema } from "@marquekey/contracts/primitives";
import { z } from "zod";
import { defineEvents } from "../entries.ts";

const reportRun = {
  runId: z.string(),
  kind: z.enum(["cohorts", "trial_funnel", "churn", "mrr_movements"]),
  mode: modeSchema,
  productId: z.string().nullable(),
  schedule: z.string().nullable(),
  recipients: z.number().int().nonnegative(),
};

export const EVENTS = defineEvents(
  "07",
  {
    webhook: [],
    internal: ["report.requested", "report.scheduled", "report.schedule_deleted", "report.downloaded"],
  },
  {
    "report.requested": z.strictObject(reportRun),
    "report.scheduled": z.strictObject(reportRun),
    "report.schedule_deleted": z.strictObject(reportRun),
    "report.downloaded": z.strictObject({ ...reportRun, sha256: z.string() }),
  },
);
