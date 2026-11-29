import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "chat:manage": permission("03", {
    owner: "full",
    admin: "full",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
