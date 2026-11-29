import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "sales_contacts:manage": permission("03", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "full",
    support: "read",
    viewer: "none",
  }),
} as const;
