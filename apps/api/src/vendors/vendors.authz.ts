import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "cloudVendors.getSlug": { permission: "vendor:manage" },
  "cloudVendors.changeSlug": { permission: "vendor:manage", writes: "live" },
};
