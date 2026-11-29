import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "brands:manage" } as const;
const write = { permission: "brands:manage", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "emailSender.get": read,
  "emailSender.update": write,
  "emailSender.checkDns": { permission: "brands:manage", writes: "live" },
  "emailOutbox.list": read,
  "emailOutbox.get": read,
};
