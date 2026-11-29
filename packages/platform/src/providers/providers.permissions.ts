import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "providers:manage": permission("08", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
