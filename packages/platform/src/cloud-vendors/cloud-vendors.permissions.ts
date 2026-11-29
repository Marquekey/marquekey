import { permission } from "../entries.ts";

const OWNER_ONLY = {
  owner: "full",
  admin: "none",
  developer: "none",
  sales: "none",
  support: "none",
  viewer: "none",
} as const;

export const PERMISSIONS = {
  "support_access:read": permission("05", OWNER_ONLY),
  "support_access:manage": permission("05", OWNER_ONLY),
} as const;
