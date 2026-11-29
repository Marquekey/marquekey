import { cronJob } from "../entries.ts";

export const JOBS = { "cliLogins.purge": cronJob("02", "40 * * * *", "all") } as const;
