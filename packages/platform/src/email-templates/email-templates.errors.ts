import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  template_variable_unknown: {
    status: 422,
    message: defineMessage("The template uses a variable that this email does not have"),
    nextStep: defineMessage("Use only the variables listed for this email"),
  },
  email_sender_not_configured: {
    status: 409,
    message: defineMessage("The vendor has no email sender yet"),
    nextStep: defineMessage("Save the sender address of your emails first"),
  },
});
