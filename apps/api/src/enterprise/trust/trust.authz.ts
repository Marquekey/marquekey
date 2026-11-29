import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "roots:manage" } as const;
const write = { permission: "roots:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "rootRotation.list": read,
  "rootRotation.adoption": read,
  "rootRotation.add": write,
  "rootRotation.update": write,
  "rootRotation.promote": write,
  "rootRotation.retire": write,
  "kmsKeys.rotateIssuer": write,
  "kmsKeys.addRoot": write,
};
