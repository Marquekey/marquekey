import { cronJob } from "../entries.ts";

export const JOBS = { "requestLogs.maintain": cronJob("02", "20 0 * * *", "all") } as const;
