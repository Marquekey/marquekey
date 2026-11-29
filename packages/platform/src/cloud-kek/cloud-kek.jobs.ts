import { cronJob } from "../entries.ts";

export const JOBS = {
  "cloud.dek.rotate": cronJob("05", "23 * * * *", "all"),
} as const;
