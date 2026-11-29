import { cronJob } from "../entries.ts";

export const JOBS = {
  "issuer.certificateCheck": cronJob("01", "0 6 * * *", "all"),
  "trust.adoptionCheck": cronJob("07", "30 6 * * *", "all"),
} as const;
