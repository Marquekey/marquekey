import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "plans:manage", scope: "plans:read", reseller: true } as const;
const write = { permission: "plans:manage", scope: "plans:write", writes: "mode", reseller: "licensed" } as const;

export const authz: AuthzMatrix = {
  "plans.list": read,
  "plans.get": read,
  "plans.offlineLife": read,
  "plans.create": write,
  "plans.update": write,
  "plans.archive": write,
  "plans.unarchive": write,
  "plans.copyToLive": { permission: "plans:manage", scope: "plans:write", writes: "live" },
};
