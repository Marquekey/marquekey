import { cronJob } from "../entries.ts";

export const JOBS = {
  "notifications.fanout": cronJob("01", "* * * * *", "all"),
  "notifications.deliver": cronJob("01", "* * * * *", "all"),
  "notifications.purge": cronJob("01", "45 3 * * *", "all"),
} as const;
