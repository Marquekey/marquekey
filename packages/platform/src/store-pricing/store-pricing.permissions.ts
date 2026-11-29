import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "store:manage": permission("03", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
} as const;
