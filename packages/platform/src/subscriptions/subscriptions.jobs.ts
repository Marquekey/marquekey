import { cronJob } from "../entries.ts";

export const JOBS = {
  "subscriptions.sync.run": cronJob("03", "* * * * *", "all"),
  "subscriptions.stripeCancel.run": cronJob("03", "* * * * *", "all"),
  "subscriptions.sweep": cronJob("03", "20 5 * * *", "all"),
  "subscriptions.endingNotices": cronJob("03", "40 8 * * *", "all"),
  "stripeEvents.purge": cronJob("03", "35 3 * * *", "all"),
} as const;
