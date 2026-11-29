import { cronJob } from "../entries.ts";

export const JOBS = {
  "providers.sweep": cronJob("08", "30 5 * * *", "all"),
} as const;
