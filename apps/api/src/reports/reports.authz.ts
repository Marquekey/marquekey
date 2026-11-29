import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "events:read", scope: "reports:read" } as const;

export const authz: AuthzMatrix = {
  "reports.emission": read,
  "reports.emissionSigned": { permission: "resellers:manage", scope: "resellers:read", reseller: true },
  "reports.revenue": read,
  "reports.trials": read,
};
