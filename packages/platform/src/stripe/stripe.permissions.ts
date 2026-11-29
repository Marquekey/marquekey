import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "stripe:manage": permission("03", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
