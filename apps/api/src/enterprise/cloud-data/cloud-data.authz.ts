import type { AuthzMatrix } from "../../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "dataExports.create": { permission: "exports:manage", writes: "live" },
};
