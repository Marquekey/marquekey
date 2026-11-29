import { cronJob } from "../entries.ts";

export const JOBS = {
  "emission.generate": cronJob("07", "30 1 1 * *", "all"),
} as const;
