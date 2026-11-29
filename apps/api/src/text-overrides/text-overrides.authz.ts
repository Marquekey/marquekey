import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "brands:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "textOverrides.list": { permission: "brands:manage", reseller: true },
  "textOverrides.put": write,
  "textOverrides.reset": write,
};
