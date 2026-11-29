import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "resellers:manage", scope: "resellers:read", reseller: true } as const;
const write = { permission: "emission_reports:manage", scope: "resellers:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "emissionReports.list": read,
  "emissionReports.export": read,
  "emissionReports.upload": write,
  "emissionReports.pull": write,
  "emissionReports.configurePull": { permission: "emission_reports:manage", writes: "mode" },
};
