import { cronJob } from "../entries.ts";

export const JOBS = {
  "sso.requestsPurge": cronJob("07", "25 * * * *", "all"),
} as const;
