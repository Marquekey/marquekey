import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("02", {
  test_mode_only: {
    status: 409,
    message: defineMessage("This is only available in test mode"),
    nextStep: defineMessage("Switch to test mode and try again"),
  },
});
