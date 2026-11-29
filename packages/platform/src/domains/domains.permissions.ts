import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "domains:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
