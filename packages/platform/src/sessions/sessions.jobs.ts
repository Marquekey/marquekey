import { cronJob } from "../entries.ts";

export const JOBS = { "auth.purge": cronJob("01", "50 3 * * *", "all") } as const;
