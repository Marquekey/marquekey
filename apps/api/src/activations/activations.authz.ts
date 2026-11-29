import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "activations.list": { permission: "licenses:operate", scope: "activations:read", reseller: true },
  "activations.deactivate": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.releaseSlot": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.acceptEpoch": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.offlineActivate": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.offlineRefresh": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.offlineDeactivate": {
    permission: "licenses:operate",
    scope: "activations:write",
    writes: "mode",
    reseller: true,
  },
  "activations.bundle": { permission: "licenses:operate", scope: "activations:write", writes: "mode", reseller: true },
};
