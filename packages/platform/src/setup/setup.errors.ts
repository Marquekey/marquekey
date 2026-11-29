import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  invalid_setup_link: {
    status: 400,
    message: defineMessage("The setup link is not valid or expired"),
    nextStep: defineMessage("Generate a new setup link on the server with marquekey-admin setup-link"),
  },
  setup_completed: {
    status: 409,
    message: defineMessage("The setup was already completed"),
    nextStep: defineMessage("Sign in with the owner account"),
  },
});
