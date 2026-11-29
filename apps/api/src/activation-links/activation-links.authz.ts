import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "activationLinks.create": {
    permission: "licenses:operate",
    scope: "licenses:operate",
    writes: "mode",
    reseller: true,
  },
};
