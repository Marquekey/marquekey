import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "payment_links:manage": permission("03", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "none",
    viewer: "none",
  }),
} as const;
