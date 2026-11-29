import { cronJob } from "../entries.ts";

export const JOBS = {
  "emails.purge": cronJob("01", "40 3 * * *", "all"),
} as const;
