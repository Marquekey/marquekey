import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "notifications:read": permission("01", {
    owner: "full",
    admin: "full",
    developer: "full",
    sales: "full",
    support: "full",
    viewer: "full",
  }),
} as const;
