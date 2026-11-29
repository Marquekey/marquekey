import { cronJob } from "../entries.ts";

export const JOBS = {
  "testData.purge": cronJob("01", "* * * * *", "all"),
  "productHosts.recheck": cronJob("01", "0 4 * * *", "all"),
} as const;
