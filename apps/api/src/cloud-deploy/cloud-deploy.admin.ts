import type { AdminCommand } from "../infra/admin.registry.ts";
import { generateAgeIdentity } from "../instance-backups/instance-backups.age.ts";
import { DeployInput, provisionCloud } from "./cloud-deploy.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "cloud provision",
    run: async (deps, _args, io) => {
      const done = await provisionCloud(deps, DeployInput.parse(JSON.parse(await io.stdin())));
      io.out(`provisioned ${done.join(", ") || "nothing"}`);
    },
  },
  {
    usage: "cloud recovery-key generate",
    needs: "nothing",
    run: async (_deps, _args, io) => {
      const key = await generateAgeIdentity();
      io.out(key.identity);
      io.err(`recipient ${key.recipient}`);
    },
  },
];
