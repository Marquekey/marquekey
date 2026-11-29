import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "webhooks:manage", scope: "webhooks:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "devListen.stream": { permission: "webhooks:manage", scope: "webhooks:write" },
  "devListen.end": write,
  "devListen.rotateSecret": write,
  "devListen.trigger": write,
  "devListen.listDeliveries": { permission: "webhooks:manage", scope: "webhooks:read" },
  "devListen.recordResult": write,
};
