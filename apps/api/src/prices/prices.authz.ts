import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "store:manage", scope: "store:read", reseller: true } as const;
const write = { permission: "store:manage", scope: "store:write", writes: "mode", reseller: "licensed" } as const;

export const authz: AuthzMatrix = {
  "prices.list": read,
  "prices.get": read,
  "prices.create": write,
  "prices.update": write,
  "prices.archive": write,
  "prices.unarchive": write,
};
