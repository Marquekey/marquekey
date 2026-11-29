import type { AuthzMatrix } from "../../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "resellerCatalog.get": { permission: "plans:manage", scope: "plans:read", reseller: true },
};
