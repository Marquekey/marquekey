import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "store:manage", scope: "store:read", reseller: true } as const;
const write = { permission: "store:manage", scope: "store:write", writes: "mode", reseller: "licensed" } as const;

export const authz: AuthzMatrix = {
  "storePlans.list": read,
  "storePlans.get": read,
  "storePlans.create": write,
  "storePlans.update": write,
  "storePlans.delete": write,
  "storeTerms.get": read,
  "storeTerms.put": write,
};
