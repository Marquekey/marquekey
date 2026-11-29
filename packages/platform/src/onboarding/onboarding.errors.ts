import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("02", {
  onboarding_product_required: {
    status: 409,
    message: defineMessage("Save the product step before this one"),
    nextStep: defineMessage("Go back to the first step and save the product"),
  },
  no_active_plan: {
    status: 409,
    message: defineMessage("The product has no active plan to base a test license on"),
    nextStep: defineMessage("Create a plan for the product in Plans, then try again"),
  },
});
