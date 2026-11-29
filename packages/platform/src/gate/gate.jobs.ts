import { cronJob } from "../entries.ts";

export const JOBS = {
  "license.refresh": cronJob("01", "40 4 * * *", "all"),
} as const;
