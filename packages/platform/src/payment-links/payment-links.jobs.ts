import { cronJob } from "../entries.ts";

export const JOBS = {
  "paymentLinks.expire": cronJob("03", "*/5 * * * *", "all"),
  "paymentLinks.refundDuplicates": cronJob("03", "*/10 * * * *", "all"),
} as const;
