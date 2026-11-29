import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "testData.purge": { permission: "roots:manage", writes: "live" },
  "testData.get": { permission: "roots:manage" },
};
