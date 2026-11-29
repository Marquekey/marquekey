import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "products:manage", scope: "usage:read" } as const;
const write = { permission: "products:manage", scope: "products:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "meters.list": read,
  "meters.get": read,
  "meters.keys": read,
  "meters.create": write,
  "meters.update": write,
  "meters.archive": write,
};
