import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "invitations.list": { permission: "users:manage" },
  "invitations.create": { permission: "users:manage", writes: "live" },
  "invitations.revoke": { permission: "users:manage", writes: "live" },
};
