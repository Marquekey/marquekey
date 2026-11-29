import { cronJob } from "../entries.ts";

export const JOBS = {
  "siem.deliver": cronJob("07", "* * * * *", "all"),
} as const;
