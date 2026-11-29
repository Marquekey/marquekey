import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "products:manage", scope: "products:read" } as const;
const write = { permission: "products:manage", scope: "products:write", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "environments.list": read,
  "environments.create": write,
  "environments.update": write,
  "environments.archive": write,
};
