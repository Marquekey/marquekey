import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "notificationTypes.list": { permission: "notifications:read", reseller: true },
  "notificationPreferences.set": { permission: "notifications:read", writes: "live", reseller: true },
};
