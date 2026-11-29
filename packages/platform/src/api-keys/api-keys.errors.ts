import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  unsupported_scope: {
    status: 422,
    message: defineMessage("An API key cannot have this scope"),
    nextStep: defineMessage("Pick scopes that your role allows in this mode"),
  },
});
