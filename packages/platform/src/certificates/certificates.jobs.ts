import { cronJob } from "../entries.ts";

export const JOBS = { "certificates.issue": cronJob("05", "* * * * *", "all") } as const;
