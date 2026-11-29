import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "products:manage", scope: "usage:read" } as const;
const write = { permission: "products:manage", scope: "products:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "usageAlertRules.list": read,
  "usageAlertRules.create": write,
  "usageAlertRules.update": write,
  "usageAlertRules.delete": write,
};
