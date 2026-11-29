import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "sso:manage" } as const;
const write = { permission: "sso:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "sso.list": read,
  "sso.get": read,
  "sso.create": write,
  "sso.update": write,
  "sso.delete": write,
  "sso.test": write,
  "sso.activate": write,
  "sso.disable": write,
};
