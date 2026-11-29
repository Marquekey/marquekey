import { cronJob } from "../entries.ts";

export const JOBS = { "dataExports.tick": cronJob("05", "* * * * *", "each") } as const;
