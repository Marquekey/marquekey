import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("02", {
  simulator_run_active: {
    status: 409,
    message: defineMessage("A simulator run is already in progress"),
    nextStep: defineMessage("Wait for it to end or cancel it, then start a new one"),
  },
  simulator_run_finished: {
    status: 409,
    message: defineMessage("The simulator run already ended"),
    nextStep: defineMessage("Start a new run if you need to simulate again"),
  },
});
