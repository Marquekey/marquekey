import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "licenses:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "read",
    viewer: "read",
  }),
  "licenses:operate": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "full",
    viewer: "none",
  }),
} as const;
