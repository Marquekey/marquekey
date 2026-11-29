import type { AuthzMatrix } from "../infra/authz.registry.ts";

const manage = { permission: "privacy:manage" } as const;

export const authz: AuthzMatrix = {
  "storeCustomers.list": manage,
  "storeCustomers.delete": { ...manage, writes: "mode" },
};
