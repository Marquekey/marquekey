import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "onboarding:manage" } as const;
const write = { permission: "onboarding:manage", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "onboarding.get": read,
  "onboarding.templates": read,
  "onboarding.snippet": { permission: "onboarding:manage", scope: "products:read" },
  "onboarding.firstVerifyStream": read,
  "onboarding.testLicense": { permission: "licenses:manage", writes: "mode" },
  "onboarding.saveStep": write,
  "onboarding.skipStep": write,
};
