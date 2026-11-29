import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "events.list": { permission: "events:read", scope: "events:read", reseller: true },
};
