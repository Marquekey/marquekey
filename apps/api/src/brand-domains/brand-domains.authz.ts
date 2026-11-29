import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "brands:manage", writes: "live", reseller: "licensed" } as const;

export const authz: AuthzMatrix = {
  "brandDomains.list": { permission: "brands:manage", reseller: true },
  "brandDomains.create": write,
  "brandDomains.check": write,
  "brandDomains.delete": write,
};
