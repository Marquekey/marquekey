import type { AdminCommand } from "../../infra/admin.registry.ts";
import { prepareNodeJoin } from "./ha.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "ha join",
    needs: "database",
    run: async (deps, _args, io) => {
      const { liveNodes, otherVersions } = await prepareNodeJoin(deps);
      io.out(`this node can join the ${liveNodes} live nodes of the instance`);
      if (otherVersions.length > 0) {
        io.err(`other nodes run ${otherVersions.join(", ")}; update every node to the same version`);
      }
    },
  },
];
