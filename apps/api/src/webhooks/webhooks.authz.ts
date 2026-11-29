import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "webhooks:manage", scope: "webhooks:read", reseller: true } as const;
const write = { permission: "webhooks:manage", scope: "webhooks:write", writes: "mode", reseller: "licensed" } as const;
const retire = { permission: "webhooks:manage", scope: "webhooks:write", writes: "mode", reseller: true } as const;

export const authz: AuthzMatrix = {
  "webhooks.list": read,
  "webhooks.get": read,
  "webhooks.create": write,
  "webhooks.update": write,
  "webhooks.delete": retire,
  "webhooks.rotateSecret": retire,
  "webhooks.listDeliveries": read,
  "webhooks.retryDelivery": write,
};
