import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  plan_limit_reached: {
    status: 409,
    message: defineMessage("The plan of this vendor reached its limit"),
    nextStep: defineMessage("Open Billing to move to a larger plan; what already exists keeps working"),
  },
  custom_domains_not_in_plan: {
    status: 409,
    message: defineMessage("The plan of this vendor has no custom domains"),
    nextStep: defineMessage("Open Billing to move to a plan with custom domains; the default host keeps working"),
  },
  checkout_unavailable: {
    status: 409,
    message: defineMessage("Buying is not available right now"),
    nextStep: defineMessage("Try again later or contact the vendor"),
  },
});
