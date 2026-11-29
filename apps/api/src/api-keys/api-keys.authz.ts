import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "apiKeys.list": { permission: "api_keys:manage", reseller: true },
  "apiKeys.limits": { permission: "api_keys:manage", reseller: true },
  "apiKeys.create": { permission: "api_keys:manage", writes: "mode", reseller: "licensed" },
  "apiKeys.revoke": { permission: "api_keys:manage", writes: "mode", reseller: true },
};
