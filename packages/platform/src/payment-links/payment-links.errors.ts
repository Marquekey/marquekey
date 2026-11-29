import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  contact_in_use: {
    status: 409,
    message: defineMessage("A payment link is addressed to this contact"),
    nextStep: defineMessage("Cancel or let the payment links of this contact expire, then delete it"),
  },
});
