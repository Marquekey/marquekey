import { cronJob } from "../entries.ts";

export const JOBS = {
  "orders.expireSwitchedOffSessions": cronJob("03", "* * * * *", "all"),
  "orders.reconcile": cronJob("03", "*/5 * * * *", "all"),
} as const;
