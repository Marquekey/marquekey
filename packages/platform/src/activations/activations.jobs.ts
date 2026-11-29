import { cronJob } from "../entries.ts";

export const JOBS = {
  "activations.ipPurge": cronJob("01", "0 2 * * *", "all"),
  "challenges.purge": cronJob("01", "*/10 * * * *", "all"),
} as const;
