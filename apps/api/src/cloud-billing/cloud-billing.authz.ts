import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "billing:read" } as const;
const write = { permission: "billing:write", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "cloudBilling.get": read,
  "cloudBilling.checkout": write,
  "cloudBilling.change": write,
  "cloudBilling.cancel": write,
  "cloudBilling.resume": write,
  "cloudBilling.sync": write,
  "cloudBilling.portal": write,
};
