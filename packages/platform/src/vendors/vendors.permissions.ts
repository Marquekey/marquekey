import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "vendor:manage": permission("05", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
  "vendor:delete": permission("05", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
