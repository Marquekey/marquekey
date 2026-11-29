import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("02", {
  listen_test_only: {
    status: 409,
    message: defineMessage("marquekey listen only works in test mode"),
    nextStep: defineMessage("Use a test mode credential to listen to events"),
  },
  listen_session_ended: {
    status: 410,
    message: defineMessage("The marquekey listen session ended"),
    nextStep: defineMessage("Run marquekey listen again to open a new session"),
  },
});
