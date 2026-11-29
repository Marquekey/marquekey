import type { AuthzMatrix } from "../../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "airgap.createBatch": { permission: "licenses:operate", scope: "activations:write", writes: "mode" },
  "airgap.listBatches": { permission: "licenses:operate", scope: "activations:read" },
  "airgap.batchResult": { permission: "licenses:operate", scope: "activations:read" },
  "relays.create": { permission: "licenses:operate", scope: "activations:write", writes: "mode" },
  "relays.list": { permission: "licenses:operate", scope: "activations:read" },
  "relays.config": { permission: "licenses:operate", scope: "activations:read" },
};
