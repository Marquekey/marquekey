import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "roots:manage" } as const;
const write = { permission: "roots:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "kmsKeys.list": read,
  "kmsKeys.create": write,
  "kmsKeys.test": write,
  "kmsKeys.delete": write,
};
