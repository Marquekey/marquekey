import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "dataExports.list": { permission: "exports:read" },
  "dataExports.download": { permission: "exports:read", scope: "exports:read" },
  "dataExports.delete": { permission: "exports:manage", writes: "live" },
  "dataImports.cancel": { permission: "imports:manage", writes: "live" },
  "dataImports.list": { permission: "imports:manage" },
  "dataImports.csvTemplate": { permission: "imports:manage" },
  "dataImports.get": { permission: "imports:manage" },
  "dataImports.create": { permission: "imports:manage", writes: "live" },
  "dataImports.apply": { permission: "imports:manage", writes: "live" },
  "vendorMove.get": { permission: "vendor:move" },
  "vendorMove.start": { permission: "vendor:move", writes: "live" },
  "vendorMove.cancel": { permission: "vendor:move", writes: "live" },
  "vendorMove.finish": { permission: "vendor:move", writes: "live" },
};
