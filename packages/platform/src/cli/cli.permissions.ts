import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "cli:sign_in": permission("02", {
    owner: "full",
    admin: "full",
    developer: "full",
    sales: "full",
    support: "full",
    viewer: "full",
  }),
} as const;
