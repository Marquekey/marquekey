import type { AuthzMatrix } from "../../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "brandAssignments.list": { permission: "brands:manage" },
  "brandAssignments.replace": { permission: "brands:manage", writes: "live" },
};
