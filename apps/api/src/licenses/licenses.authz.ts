import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "licenses:manage", scope: "licenses:read", reseller: true } as const;
const write = { permission: "licenses:manage", scope: "licenses:write", writes: "mode", reseller: true } as const;
const operate = { permission: "licenses:operate", scope: "licenses:operate", writes: "mode", reseller: true } as const;

export const authz: AuthzMatrix = {
  "licenses.list": read,
  "licenses.get": read,
  "licenses.document": read,
  "licenses.getCommercial": read,
  "licenses.putCommercial": write,
  "licenses.create": write,
  "licenses.update": write,
  "licenses.delete": write,
  "licenses.revoke": write,
  "licenses.suspend": { permission: "licenses:manage", scope: "licenses:operate", writes: "mode", reseller: true },
  "licenses.resume": { permission: "licenses:manage", scope: "licenses:operate", writes: "mode", reseller: true },
  "licenses.rotateKey": operate,
  "licenses.sendKey": operate,
};
