import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "audit:manage", scope: "audit:export" } as const;
const write = { permission: "audit:manage", scope: "audit:export", writes: "live" } as const;
const settings = { permission: "audit:manage" } as const;

export const authz: AuthzMatrix = {
  "events.search": { permission: "events:read", scope: "events:read", reseller: true },
  "audit.getSettings": settings,
  "audit.updateSettings": { ...settings, writes: "live" },
  "audit.createExport": write,
  "audit.listExports": read,
  "audit.downloadExport": read,
  "audit.verifyChain": read,
};
