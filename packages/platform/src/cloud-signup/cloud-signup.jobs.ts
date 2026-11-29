import { cronJob } from "../entries.ts";

export const JOBS = { "signup.purgeUnverified": cronJob("05", "25 * * * *", "all") } as const;
