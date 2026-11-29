import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "roots:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "resellerExchange.get": { permission: "roots:manage" },
  "resellerExchange.configure": write,
  "resellerExchange.sync": write,
};
