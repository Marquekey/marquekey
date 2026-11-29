import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "onboarding:manage": permission("02", {
    owner: "full",
    admin: "full",
    developer: "read",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
