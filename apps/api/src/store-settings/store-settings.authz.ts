import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "storeSettings.get": { permission: "store:manage", scope: "store:read", reseller: true },
  "storeSettings.update": { permission: "store:manage", scope: "store:write", writes: "mode" },
  "storeSettings.saleMode": { permission: "store:manage", scope: "store:write", writes: "live" },
};
