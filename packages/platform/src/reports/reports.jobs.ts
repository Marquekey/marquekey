import { cronJob } from "../entries.ts";

export const JOBS = {
  "reports.advanced": cronJob("07", "* * * * *", "all"),
} as const;
