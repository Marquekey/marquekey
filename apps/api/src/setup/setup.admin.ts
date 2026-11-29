import type { AdminCommand } from "../infra/admin.registry.ts";
import { issueSetupLink } from "./setup.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "setup-link",
    run: async (deps, _args, io) => {
      const { url, expiresAt } = await issueSetupLink(deps);
      io.out(url);
      io.err(`works once, expires at ${expiresAt.toISOString()}; never paste it in a log`);
    },
  },
];
