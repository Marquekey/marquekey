import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "siem:manage", scope: "siem:read" } as const;
const write = { permission: "siem:manage", scope: "siem:write", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "siem.list": read,
  "siem.get": read,
  "siem.create": write,
  "siem.update": write,
  "siem.delete": write,
  "siem.test": write,
  "siem.pause": write,
  "siem.resume": write,
  "siem.replay": write,
};
