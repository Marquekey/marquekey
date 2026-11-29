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
  "billing:read": permission("05", OWNER_ONLY),
  "billing:write": permission("05", OWNER_ONLY),
} as const;
