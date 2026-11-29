import type { AdminCommand } from "../infra/admin.registry.ts";
import { CLOUDFLARE_TOKEN_SECRET, FALLBACK_EAB_SECRET, storeTlsSecret } from "./certificates.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "tls cloudflare-token set",
    run: async (deps, _args, io) => {
      await storeTlsSecret(deps, CLOUDFLARE_TOKEN_SECRET, (await io.stdin()).trim());
      io.out("stored");
    },
  },
  {
    usage: "tls fallback-eab set <key-id>",
    run: async (deps, args, io) => {
      const keyId = args[3] ?? "";
      const hmacKey = (await io.stdin()).trim();
      await storeTlsSecret(deps, FALLBACK_EAB_SECRET, JSON.stringify({ keyId, hmacKey }));
      io.out("stored");
    },
  },
];
