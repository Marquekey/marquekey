import { cronJob } from "../entries.ts";

export const JOBS = {
  "chat.deliver": cronJob("03", "* * * * *", "all"),
  "chat.purge": cronJob("03", "20 4 * * *", "all"),
} as const;
