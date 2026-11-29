import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  siem_destination_invalid: {
    status: 422,
    message: defineMessage("The SIEM destination is not valid"),
    nextStep: defineMessage("Fix the field named in the detail; the address must be public HTTPS without credentials"),
  },
  siem_destination_limit_reached: {
    status: 409,
    message: defineMessage("This vendor has reached its limit of SIEM destinations"),
    nextStep: defineMessage("Delete a destination you do not use, or ask the operator to raise the limit"),
  },
  siem_replay_out_of_range: {
    status: 422,
    message: defineMessage("The replay date is outside the retention of the events"),
    nextStep: defineMessage("Pick a date inside the retention period and not in the future"),
  },
});
