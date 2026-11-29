import { cronJob } from "../entries.ts";

export const JOBS = {
  "distribution.certificateCheck": cronJob("07", "30 6 * * *", "all"),
} as const;
