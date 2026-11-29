import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "scim:manage" } as const;
const write = { permission: "scim:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "scimTokens.list": read,
  "scimTokens.create": write,
  "scimTokens.revoke": write,
  "scimGroups.list": read,
  "scimMappings.create": write,
  "scimMappings.delete": write,
};
