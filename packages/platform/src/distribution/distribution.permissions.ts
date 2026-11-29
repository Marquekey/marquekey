import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "distribution:manage": permission("07", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
