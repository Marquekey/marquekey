import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "stripe:manage" } as const;
const write = { permission: "stripe:manage", writes: "mode" } as const;

const reseller = { reseller: true, resellerPermission: "resellers:manage" } as const;
const licensed = { reseller: "licensed", resellerPermission: "resellers:manage" } as const;

export const authz: AuthzMatrix = {
  "stripeConnections.list": { ...read, ...reseller },
  "stripeConnections.create": { ...write, ...licensed },
  "stripeConnections.reconnect": { ...write, ...licensed },
  "stripeConnections.test": { ...write, ...licensed },
  "stripeConnections.delete": { ...write, ...licensed },
  "stripeConnections.assign": write,
  "stripeConnections.unassign": write,
  "stripeConnect.start": read,
  "stripeConnect.callback": read,
};
