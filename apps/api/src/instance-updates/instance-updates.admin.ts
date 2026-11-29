import type { AdminCommand } from "../infra/admin.registry.ts";
import { applyStatus, parseStatus } from "./instance-updates.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "instance-update finish",
    needs: "database",
    run: async (deps, _args, io) => {
      const row = await applyStatus(deps, parseStatus(await io.stdin()));
      if (!row) {
        throw new Error("no update matches this status");
      }
      io.out(`${row.id} ${row.status}`);
    },
  },
];
