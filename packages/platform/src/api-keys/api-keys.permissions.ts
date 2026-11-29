import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "api_keys:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
