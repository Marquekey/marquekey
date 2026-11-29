import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "licenses:manage", scope: "trials:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "trials.list": { permission: "licenses:manage", scope: "licenses:read" },
  "trials.create": write,
  "trials.extend": write,
  "trials.convert": write,
};
