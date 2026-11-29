import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  subscription_active: {
    status: 409,
    message: defineMessage("This license has a live subscription"),
    nextStep: defineMessage("Cancel the subscription first"),
  },
});
