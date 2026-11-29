import { cronJob } from "../entries.ts";

export const JOBS = { "cloud.activeLicenses.snapshot": cronJob("05", "30 0 * * *", "each") } as const;
