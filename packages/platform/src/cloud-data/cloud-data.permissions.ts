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
  "exports:read": permission("05", OWNER_ONLY),
  "exports:manage": permission("05", OWNER_ONLY),
  "imports:manage": permission("05", OWNER_ONLY),
  "vendor:move": permission("05", OWNER_ONLY),
} as const;
