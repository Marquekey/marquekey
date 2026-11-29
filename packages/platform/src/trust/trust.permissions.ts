import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "roots:manage": permission("01", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
