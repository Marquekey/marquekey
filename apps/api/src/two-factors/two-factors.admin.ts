import type { AdminCommand } from "../infra/admin.registry.ts";
import { resetSecondFactor } from "./two-factors.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "user reset-2fa <email>",
    run: async (deps, [, , email = ""], io) => {
      const reset = await resetSecondFactor(deps, email);
      io.out(
        `${reset.email}: authenticator app ${reset.removedTotp ? "removed" : "was not on"}, ${reset.removedPasskeys} passkeys removed, ${reset.sessionsRevoked} sessions signed out; the next sign-in asks to set up a second factor`,
      );
    },
  },
];
