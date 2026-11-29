import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "users.list": { permission: "users:manage" },
  "users.update": { permission: "users:manage", writes: "live" },
  "users.remove": { permission: "users:manage", writes: "live" },
  "users.transferOwnership": { permission: "vendor:manage", writes: "live" },
};
