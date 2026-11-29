import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "authPolicy.get": { permission: "users:manage" },
  "authPolicy.update": { permission: "vendor:manage", writes: "live" },
};
