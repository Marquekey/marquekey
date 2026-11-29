import { cronJob } from "../entries.ts";

export const JOBS = {
  "storeSessions.purge": cronJob("03", "17 * * * *", "all"),
} as const;
