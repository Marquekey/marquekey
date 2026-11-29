import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "resellers:manage", scope: "resellers:read", reseller: true } as const;
const write = { permission: "resellers:manage", scope: "resellers:write", writes: "mode" } as const;
const assign = { permission: "resellers:assign", scope: "resellers:write", writes: "mode" } as const;
const govern = { permission: "resellers:govern", scope: "resellers:write", writes: "mode" } as const;
const root = { permission: "roots:manage", writes: "live" } as const;
const members = { permission: "resellers:manage", writes: "live", reseller: true } as const;

export const authz: AuthzMatrix = {
  "resellers.list": read,
  "resellers.get": read,
  "resellers.create": assign,
  "resellers.update": { ...write, reseller: true },
  "resellers.suspend": govern,
  "resellers.resume": govern,
  "resellers.end": govern,
  "resellers.createIssuer": root,
  "kmsKeys.createResellerIssuer": root,
  "resellers.installCertificate": root,
  "resellers.revokeIssuer": root,
  "resellers.uploadRequest": root,
  "resellers.certificate": { permission: "resellers:manage", scope: "resellers:read" },
  "resellers.regenerateExchangeToken": govern,
  "resellers.package": { permission: "metadata_schemas:manage", scope: "resellers:read" },
  "resellers.listMembers": { permission: "resellers:manage", reseller: true },
  "resellers.addMember": members,
  "resellers.removeMember": members,
  "resellers.changePlan": assign,
  "resellers.listInvitations": { permission: "resellers:manage", reseller: true },
  "resellers.invite": members,
  "resellers.revokeInvitation": members,
};
