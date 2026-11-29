import { cronJob } from "../entries.ts";

export const JOBS = {
  "artifacts.purge": cronJob("08", "20 4 * * *", "all"),
  "artifacts.manifestResign": cronJob("08", "40 * * * *", "all"),
} as const;
