import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "customers:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "read",
    viewer: "read",
  }),
} as const;
