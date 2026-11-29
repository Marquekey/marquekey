import { cronJob } from "../entries.ts";

export const JOBS = { "cloud.billing.sweep": cronJob("05", "23 4 * * *", "each") } as const;
