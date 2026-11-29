import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "scim:manage": permission("07", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
