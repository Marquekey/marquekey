import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "settings.list": { permission: "settings:manage" },
  "settings.update": { permission: "settings:manage", writes: "live" },
};
