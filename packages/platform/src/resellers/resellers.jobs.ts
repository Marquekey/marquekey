import { cronJob } from "../entries.ts";

export const JOBS = {
  "resellers.certificateCheck": cronJob("07", "15 6 * * *", "all"),
  "resellers.certificateRenew": cronJob("07", "*/5 * * * *", "all"),
  "resellers.closeRenewals": cronJob("07", "20 * * * *", "all"),
  "resellerExchange.sync": cronJob("07", "45 6 * * *", "all"),
  "resellers.reportDue": cronJob("07", "30 7 * * *", "all"),
} as const;
