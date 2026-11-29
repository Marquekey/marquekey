import type { AuthzMatrix } from "../../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "floating.listLeases": { permission: "licenses:operate", scope: "activations:read", reseller: true },
  "floating.revokeLease": {
    permission: "licenses:operate",
    scope: "floating:operate",
    writes: "mode",
    reseller: true,
  },
};
