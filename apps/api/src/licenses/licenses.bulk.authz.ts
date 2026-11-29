import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "licenses:manage", scope: "licenses:read", reseller: true } as const;
const write = { permission: "licenses:manage", scope: "licenses:write", writes: "mode", reseller: true } as const;

export const authz: AuthzMatrix = {
  "licenses.bulkPreview": write,
  "licenses.bulkApply": write,
  "licenses.bulkGet": read,
};
