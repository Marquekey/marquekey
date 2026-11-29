import { cronJob } from "../entries.ts";

export const JOBS = { "devListen.expire": cronJob("02", "*/5 * * * *", "all") } as const;
