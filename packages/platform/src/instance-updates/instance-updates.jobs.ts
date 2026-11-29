import { cronJob } from "../entries.ts";

export const UPDATE_CHECK_PERIOD_MINUTES = 15;

export const JOBS = {
  "updates.check": cronJob("U", `*/${UPDATE_CHECK_PERIOD_MINUTES} * * * *`, "all"),
} as const;
