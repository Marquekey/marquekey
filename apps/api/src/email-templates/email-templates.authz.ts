import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "brands:manage", reseller: true } as const;
const write = { permission: "brands:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "emailTemplates.list": read,
  "emailTemplates.put": write,
  "emailTemplates.reset": write,
  "emailTemplates.preview": { permission: "brands:manage", access: "read", reseller: true },
  "emailTemplates.sendTest": write,
};
