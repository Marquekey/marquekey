import { cronJob } from "../entries.ts";

export const JOBS = {
  "audit.exports": cronJob("07", "* * * * *", "all"),
  "audit.chain": cronJob("07", "10 * * * *", "all"),
} as const;
