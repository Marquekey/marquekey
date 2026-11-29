import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "vendorDeletion.get": { permission: "vendor:delete" },
  "vendorDeletion.request": { permission: "vendor:delete", writes: "live" },
  "vendorDeletion.cancel": { permission: "vendor:delete", writes: "live" },
  "vendorDeletion.cancelRenewals": { permission: "vendor:delete", writes: "live" },
};
