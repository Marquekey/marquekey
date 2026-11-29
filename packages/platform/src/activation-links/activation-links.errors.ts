import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  activation_code_rate_limited: {
    status: 429,
    message: defineMessage("Too many activation codes tried from this address"),
    nextStep: defineMessage("Wait an hour and check the code before trying again"),
  },
});
