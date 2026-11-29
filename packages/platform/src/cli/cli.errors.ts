import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("02", {
  slow_down: {
    status: 429,
    message: defineMessage("The CLI asks too often whether the sign-in was approved"),
    nextStep: defineMessage("Wait the seconds in the answer before asking again"),
  },
  cli_login_denied: {
    status: 403,
    message: defineMessage("The sign-in of the CLI was denied in the dashboard"),
    nextStep: defineMessage("Run marquekey auth login again and approve the code"),
  },
  cli_login_expired: {
    status: 410,
    message: defineMessage("The sign-in of the CLI expired or was already used"),
    nextStep: defineMessage("Run marquekey auth login again and approve the code in time"),
  },
});
