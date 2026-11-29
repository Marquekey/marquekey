import type { AuthzMatrix } from "../infra/authz.registry.ts";

const write = { permission: "simulator:run", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "simulator.create": write,
  "simulator.cancel": write,
  "simulator.list": { permission: "simulator:run" },
  "simulator.get": { permission: "simulator:run" },
};
