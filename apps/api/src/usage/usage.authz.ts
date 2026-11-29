import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "usage.license": { permission: "events:read", scope: "usage:read" },
  "usage.periods": { permission: "events:read", scope: "usage:read" },
  "usage.breakdown": { permission: "events:read", scope: "usage:read" },
};
