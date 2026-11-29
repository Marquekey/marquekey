import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  domain_exists: {
    status: 409,
    message: defineMessage("This domain is already added"),
    nextStep: defineMessage("Verify the existing domain instead of adding it again"),
  },
});
