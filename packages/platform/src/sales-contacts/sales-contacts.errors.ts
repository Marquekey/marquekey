import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  sales_contact_rate_limited: {
    status: 429,
    message: defineMessage("Too many contact requests from this address"),
    nextStep: defineMessage("Wait an hour or write to the vendor by email"),
  },
});
