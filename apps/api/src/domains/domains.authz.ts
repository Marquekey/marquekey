import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "domains.list": { permission: "domains:manage" },
  "domains.create": { permission: "domains:manage", writes: "live" },
  "domains.check": { permission: "domains:manage", writes: "live" },
  "domains.delete": { permission: "domains:manage", writes: "live" },
};
