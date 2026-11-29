import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "storePlans.quote": { permission: "store:manage", scope: "store:read", access: "read" },
};
