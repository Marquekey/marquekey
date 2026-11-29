import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "distribution:manage", scope: "distribution:read" } as const;
const write = { permission: "distribution:manage", scope: "distribution:write", writes: "mode" } as const;
const root = { permission: "roots:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "distribution.listIssuers": read,
  "distribution.createIssuer": root,
  "kmsKeys.createDistributionIssuer": root,
  "distribution.revokeIssuer": root,
  "distribution.listSchemas": read,
  "distribution.createSchema": { permission: "distribution:manage", scope: "distribution:write", writes: "live" },
  "distribution.listBrands": read,
  "distribution.getBrand": read,
  "distribution.listBrandVersions": read,
  "distribution.createBrand": write,
  "distribution.updateBrand": write,
  "distribution.signBrand": write,
  "distribution.restoreBrand": write,
  "distribution.downloadBundle": read,
};
