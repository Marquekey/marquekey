import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "events:read", scope: "usage:read" } as const;
const operate = { permission: "licenses:operate", scope: "licenses:operate", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "usage.preview": read,
  "usage.override": operate,
  "usage.removeOverride": operate,
  "usage.resolveDispute": operate,
  "usage.retry": operate,
};
