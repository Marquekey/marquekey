import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "domains:manage" } as const;
const write = { permission: "domains:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "storeSocialProviders.list": read,
  "storeSocialProviders.update": write,
  "storeSocialProviders.remove": write,
};
