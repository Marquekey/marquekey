import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "store:manage", scope: "store:read" } as const;
const write = { permission: "store:manage", scope: "store:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "supportLevels.list": read,
  "supportLevels.get": read,
  "supportLevels.create": write,
  "supportLevels.update": write,
  "supportLevels.archive": write,
  "supportLevels.unarchive": write,
};
