import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "user.second_factor_disabled": notice("01", {
    group: "licensing",
    description: defineMessage("A member of your vendor turned off a second factor"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({ method: z.enum(["totp"]) }),
    render: ({ subject }, _) => ({
      title: _(defineMessage("A member turned off a second factor")),
      text: _(
        defineMessage(
          "{email} turned off the authenticator app as a second factor. If it was not them, revoke their sessions in Users and review the events of the account.",
        ),
        { email: subject.name },
      ),
      path: "/organization/users",
      fields: [{ label: _(defineMessage("User")), value: subject.name }],
    }),
  }),
} as const;
