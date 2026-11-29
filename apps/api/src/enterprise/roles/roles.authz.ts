import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "roles:manage" } as const;
const write = { permission: "roles:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "roles.list": read,
  "roles.get": read,
  "roles.create": write,
  "roles.update": write,
  "roles.archive": write,
  "productGrants.list": read,
  "productGrants.create": write,
  "productGrants.delete": write,
};
