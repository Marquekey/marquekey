import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "products.list": { permission: "products:manage", scope: "products:read" },
  "products.get": { permission: "products:manage", scope: "products:read" },
  "products.create": { permission: "products:manage", scope: "products:write", writes: "mode" },
  "products.update": {
    permission: "products:manage",
    scope: "products:write",
    writes: "live",
    liveDenied: "catalog_requires_live",
  },
  "products.archive": {
    permission: "products:manage",
    scope: "products:write",
    writes: "live",
    liveDenied: "catalog_requires_live",
  },
  "products.unarchive": {
    permission: "products:manage",
    scope: "products:write",
    writes: "live",
    liveDenied: "catalog_requires_live",
  },
  "products.goLiveChecklist": { permission: "products:manage" },
  "products.goLive": { permission: "roots:manage", writes: "live" },
  "products.restore": { permission: "roots:manage", writes: "live" },
  "products.importPackage": { permission: "roots:manage", writes: "live" },
};
