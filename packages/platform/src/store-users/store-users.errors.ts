import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  invalid_token: {
    status: 401,
    message: defineMessage("The link or the session is not valid or has expired"),
    nextStep: defineMessage("Sign in again or ask for a new link"),
  },
  portal_forbidden: {
    status: 403,
    message: defineMessage("Your contact cannot manage the licenses of this customer"),
    nextStep: defineMessage("Ask a manager of your company or the vendor for access"),
  },
});
