import { cronJob } from "../entries.ts";

export const JOBS = {
  "trials.notices": cronJob("03", "23 * * * *", "all"),
} as const;
