import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "roots.publicKeys": { permission: "products:manage", scope: "products:read" },
  "roots.get": { permission: "roots:manage" },
  "roots.create": { permission: "roots:manage", writes: "live" },
  "roots.backup": { permission: "roots:manage", writes: "live" },
  "roots.import": { permission: "roots:manage", writes: "live" },
  "roots.moveToChain": { permission: "roots:manage", writes: "live" },
  "roots.markCompromised": { permission: "roots:manage", writes: "live" },
  "issuers.list": { permission: "roots:manage" },
  "issuers.rotate": { permission: "roots:manage", writes: "live" },
  "issuers.renew": { permission: "roots:manage", writes: "live" },
  "issuers.revoke": { permission: "roots:manage", writes: "live" },
  "issuers.installCertificate": { permission: "roots:manage", writes: "live" },
  "revocations.upload": { permission: "roots:manage", writes: "live" },
};
