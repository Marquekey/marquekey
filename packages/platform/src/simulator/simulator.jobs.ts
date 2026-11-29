import { cronJob } from "../entries.ts";

export const JOBS = { "simulator.run": cronJob("02", "* * * * *", "all") } as const;
