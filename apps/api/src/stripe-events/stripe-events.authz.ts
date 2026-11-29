import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "store:manage", scope: "store:write", writes: "mode", reseller: true } as const;

const read = { permission: "store:manage", scope: "store:read", reseller: true } as const;

export const authz: AuthzMatrix = {
  "orders.list": read,
  "subscriptions.list": read,
  "orders.get": read,
  "subscriptions.get": read,
  "orders.retry": write,
  "subscriptions.sync": write,
  "subscriptions.cancel": write,
};
