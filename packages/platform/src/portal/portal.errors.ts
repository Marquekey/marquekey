import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  offline_not_included: {
    status: 409,
    message: defineMessage("This license does not include activation without network"),
    nextStep: defineMessage("Choose a plan that allows offline use or contact the vendor"),
  },
});
