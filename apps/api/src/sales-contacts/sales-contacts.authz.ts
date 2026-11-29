import type { AuthzMatrix } from "../infra/authz.registry.ts";

const manage = { permission: "sales_contacts:manage" } as const;

export const authz: AuthzMatrix = {
  "salesContacts.list": manage,
  "salesContacts.update": { ...manage, writes: "mode" },
  "salesContacts.delete": { permission: "privacy:manage", writes: "mode" },
};
