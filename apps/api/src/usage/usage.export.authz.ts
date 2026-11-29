import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "events:read", scope: "usage:read" } as const;

export const authz: AuthzMatrix = {
  "usage.export": read,
  "usage.report": read,
};
