import { cronJob } from "../entries.ts";

export const JOBS = {
  "brandDomains.recheck": cronJob("03", "23 * * * *", "all"),
} as const;
