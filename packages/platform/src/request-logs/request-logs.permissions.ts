import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "request_logs:read": permission("02", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
