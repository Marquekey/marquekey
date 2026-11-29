import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  invalid_invitation: {
    status: 400,
    message: defineMessage("The invitation does not exist, expired or was already used"),
    nextStep: defineMessage("Ask for a new invitation"),
  },
});
