import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "artifacts:manage": permission("08", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "none",
    support: "none",
    viewer: "read",
  }),
  "artifact_storage:manage": permission("08", {
    owner: "full",
    admin: "none",
    developer: "none",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
