import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "resellers:manage": permission("07", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
  "resellers:assign": permission("07", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "none",
    viewer: "none",
  }),
  "resellers:govern": permission("07", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
