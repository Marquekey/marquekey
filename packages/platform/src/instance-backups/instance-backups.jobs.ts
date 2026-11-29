import { cronJob } from "../entries.ts";

export const JOBS = {
  "backups.tick": cronJob("01", "* * * * *", "all"),
} as const;
