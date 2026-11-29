import { z } from "zod";
import type { AdminCommand } from "../infra/admin.registry.ts";
import { applyInstallerSettings } from "./settings.service.ts";

const Changes = z.array(z.object({ name: z.string(), value: z.unknown() }).strict()).max(10);

export const commands: AdminCommand[] = [
  {
    usage: "settings apply-installer",
    run: async (deps, _args, io) => {
      const changes = Changes.parse(JSON.parse(await io.stdin()));
      await applyInstallerSettings(deps, changes);
      io.out(`applied ${changes.map((change) => change.name).join(", ") || "nothing"}`);
    },
  },
];
