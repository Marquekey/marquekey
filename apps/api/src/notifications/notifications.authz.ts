import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "notifications.list": { permission: "notifications:read", reseller: true },
  "notifications.getUnreadCount": { permission: "notifications:read", reseller: true },
  "notifications.markRead": { permission: "notifications:read", writes: "live", reseller: true },
  "notifications.markAllRead": { permission: "notifications:read", writes: "live", reseller: true },
};
