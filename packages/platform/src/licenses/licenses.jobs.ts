import { cronJob } from "../entries.ts";

export const JOBS = {
  "licenses.expiringNotices": cronJob("01", "0 8 * * *", "all"),
  "licenses.expire": cronJob("01", "0 1 * * *", "all"),
  "licenses.bulkApply": cronJob("01", "* * * * *", "all"),
} as const;
