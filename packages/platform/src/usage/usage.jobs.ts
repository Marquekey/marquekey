import { cronJob } from "../entries.ts";

export const JOBS = {
  "usage.compact": cronJob("01", "30 2 * * *", "all"),
  "usage.periods.open": cronJob("06", "*/5 * * * *", "all"),
  "usage.periods.rollup": cronJob("06", "7 * * * *", "all"),
  "usage.periods.tick": cronJob("06", "37 * * * *", "all"),
  "usage.periods.close": cronJob("06", "39 * * * *", "all"),
  "usage.preview.send": cronJob("06", "47 * * * *", "all"),
} as const;
