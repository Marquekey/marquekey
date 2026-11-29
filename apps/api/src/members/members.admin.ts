import type { AdminCommand } from "../infra/admin.registry.ts";
import { setOperatorFromConsole } from "./members.service.ts";

export const commands: AdminCommand[] = [
  {
    usage: "operator set <email>",
    run: async (deps, [, , email = ""], io) => {
      const result = await setOperatorFromConsole(deps, email);
      io.out(
        result.isChanged
          ? `${result.email} is now the operator of the instance`
          : `${result.email} already is the operator of the instance`,
      );
    },
  },
];
