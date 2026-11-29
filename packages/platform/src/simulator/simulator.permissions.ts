import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "simulator:run": permission("02", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
