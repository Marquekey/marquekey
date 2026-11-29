import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "store:manage", scope: "store:read" } as const;
const write = { permission: "store:manage", scope: "store:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "addons.list": read,
  "addons.get": read,
  "addons.create": write,
  "addons.update": write,
  "addons.archive": write,
  "addons.unarchive": write,
};
