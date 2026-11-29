import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "plans:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
