import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "events:read": permission("01", {
    owner: "full",
    admin: "full",
    developer: "full",
    sales: "full",
    support: "full",
    viewer: "full",
  }),
  "settings:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "read",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
