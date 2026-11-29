import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  plan_exists: {
    status: 409,
    message: defineMessage("A plan with this slug already exists"),
    nextStep: defineMessage("Use another slug"),
  },
  system_plan: {
    status: 409,
    message: defineMessage("The custom plan is managed by the system"),
    nextStep: defineMessage("Put the features and limits in the overrides of each license instead"),
  },
  unknown_plan: {
    status: 422,
    message: defineMessage("The plan does not exist"),
    nextStep: defineMessage("Check the plan id in this product and mode"),
  },
  plan_archived: {
    status: 422,
    message: defineMessage("The plan is archived"),
    nextStep: defineMessage("Choose an active plan, or unarchive this one"),
  },
  invalid_terms: {
    status: 422,
    message: defineMessage("The features or limits are outside the catalog of the product"),
    nextStep: defineMessage("Use only features and limits of the catalog, and limits of enabled features"),
  },
});
