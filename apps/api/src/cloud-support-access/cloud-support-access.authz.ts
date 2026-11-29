import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "cloudSupportAccess.list": { permission: "support_access:read" },
  "cloudSupportAccess.approve": { permission: "support_access:manage", writes: "live" },
  "cloudSupportAccess.revoke": { permission: "support_access:manage", writes: "live" },
};
