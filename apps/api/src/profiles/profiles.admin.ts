import type { AdminCommand } from "../infra/admin.registry.ts";
import { seedProfile } from "./profiles.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "seed-cloud",
    run: async (deps, _args, io) => {
      const written = await seedProfile(deps, "cloud");
      io.out(written.length === 0 ? "the cloud profile was already seeded" : `seeded ${written.join(", ")}`);
    },
  },
];
