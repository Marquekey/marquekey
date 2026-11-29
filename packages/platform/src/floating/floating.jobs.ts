import { cronJob } from "../entries.ts";

export const JOBS = {
  "floating.expire": cronJob("07", "* * * * *", "all"),
} as const;
