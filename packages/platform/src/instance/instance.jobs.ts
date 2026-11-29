import { cronJob, eventJob } from "../entries.ts";

export const JOBS = {
  "partitions.ensure": cronJob("01", "5 0 * * *", "all"),
  "idempotency.purge": cronJob("01", "15 3 * * *", "all"),
  "rateLimits.purge": cronJob("01", "30 3 * * *", "all"),
  "emails.send": eventJob("01"),
} as const;
