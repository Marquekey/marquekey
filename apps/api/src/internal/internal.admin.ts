import type { AdminCommand } from "../infra/admin.registry.ts";
import { storeTlsAskSecret } from "./internal.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "tls-ask-secret set",
    run: async (deps, _args, io) => {
      await storeTlsAskSecret(deps, (await io.stdin()).trim());
      io.out("stored");
    },
  },
];
