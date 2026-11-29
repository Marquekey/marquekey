import { cronJob } from "../entries.ts";

export const JOBS = { "events.purge": cronJob("01", "30 1 * * *", "all") } as const;
