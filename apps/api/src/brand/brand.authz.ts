import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "brands:manage", reseller: true } as const;
const write = { permission: "brands:manage", writes: "live", reseller: "licensed" } as const;

export const authz: AuthzMatrix = {
  "brands.list": read,
  "brands.get": read,
  "brands.create": write,
  "brands.update": write,
  "brands.preview": { permission: "brands:manage", writes: "mode", reseller: true },
  "brands.getAsset": read,
  "brands.putAsset": write,
  "brands.deleteAsset": write,
};
