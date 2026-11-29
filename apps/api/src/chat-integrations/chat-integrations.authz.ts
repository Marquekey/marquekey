import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "chat:manage" } as const;
const write = { permission: "chat:manage", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "chatIntegrations.list": read,
  "chatIntegrations.get": read,
  "chatIntegrations.create": write,
  "chatIntegrations.update": write,
  "chatIntegrations.delete": write,
  "chatIntegrations.test": write,
};
