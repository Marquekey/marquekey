import { cronJob } from "../entries.ts";

export const JOBS = {
  "webhooks.deliver": cronJob("01", "* * * * *", "all"),
  "webhooks.purge": cronJob("01", "50 3 * * *", "all"),
} as const;
