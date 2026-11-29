import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "emission_reports:manage": permission("07", {
    owner: "full",
    admin: "full",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
