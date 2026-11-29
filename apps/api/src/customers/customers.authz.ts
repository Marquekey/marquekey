import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "customers:manage", scope: "customers:read", reseller: true } as const;
const write = {
  permission: "customers:manage",
  scope: "customers:write",
  writes: "mode",
  reseller: "licensed",
} as const;

export const authz: AuthzMatrix = {
  "customers.list": read,
  "customers.get": read,
  "customers.create": write,
  "customers.update": write,
  "customers.delete": write,
  "customers.archive": write,
  "customers.unarchive": write,
  "contacts.list": read,
  "contacts.create": write,
  "contacts.delete": write,
};
