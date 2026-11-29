import { cronJob } from "../entries.ts";

export const JOBS = { "cloud.deletion.purge": cronJob("05", "*/10 * * * *", "each") } as const;
