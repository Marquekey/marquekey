import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "productHosts.list": { permission: "product_hosts:manage", scope: "products:read", reseller: true },
  "productHosts.create": {
    permission: "product_hosts:manage",
    scope: "products:write",
    writes: "mode",
    reseller: "licensed",
  },
  "productHosts.check": {
    permission: "product_hosts:manage",
    scope: "products:write",
    writes: "mode",
    reseller: "licensed",
  },
  "productHosts.delete": {
    permission: "product_hosts:manage",
    scope: "products:write",
    writes: "mode",
    reseller: "licensed",
  },
};
